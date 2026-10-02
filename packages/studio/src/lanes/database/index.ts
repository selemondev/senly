// The executor resolves lazily, so an app without a readable driver gets `no_sql_access` instead of a connector that refuses to start.
import { createHash } from "node:crypto";

import { QUERY_RUNS_MAX } from "./contract";
import type {
	CancelResult,
	DatabaseDialect,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
	TableMeta,
} from "./contract";
import { StudioDatabaseError } from "./errors";
import { resolveSqlExecutor, STATEMENT_TIMEOUT_MS } from "./executor";
import type { SqlExecutor } from "./executor";
import { introspectPostgres } from "./introspect";
import { countRows, readRows } from "./read";
import type { CountQuery } from "./read";
import { runQuery } from "./run";
import type { ConfirmationMap } from "./run";

export type { CountQuery } from "./read";

/** The part of `senly.$schema` the lane needs: declared table names mark a table as Senly-owned. */
export type SenlySchemaTables = {
	tables?: ReadonlyArray<{ name: string }> | undefined;
};

/** Written only by the memoized capture, so the hash and its snapshot never disagree. */
export type ServedSchema = {
	snapshot: SchemaSnapshot;
	schemaHash: string;
};

/** Hash that write confirmations bind to; throws before the first capture, which the console never hits because it loads `/schema` first. */
export const currentSchemaHash = (served: ServedSchema | null): string => {
	if (served === null) {
		throw new Error(
			"the database lane was asked for a schema hash before it captured a schema",
		);
	}
	return served.schemaHash;
};

// Excludes `capturedAt` (a refresh is not drift) and `readOnly` (its flip is refused as `read_only_connector`).
// Key order is stable because the snapshot is built from fixed object literals.
const schemaHashOf = (dialect: DatabaseDialect, tables: TableMeta[]): string =>
	createHash("md5").update(JSON.stringify({ dialect, tables })).digest("hex");

export type DatabaseLane = {
	/** The cached snapshot, captured on first use. */
	schema(): Promise<SchemaSnapshot>;
	rows(query: RowsQuery): Promise<RowsPage>;
	count(query: CountQuery): Promise<RowCount>;
	/** The request's `runId` can be cancelled only until the run sends `commit`. */
	query(request: QueryRequest): Promise<QueryResult>;
	/** `cancelled: true` means this run will reject with `cancelled`; `false` means nothing was left to stop. */
	cancel(runId: string): Promise<CancelResult>;
	/** Re-introspect after a migration and replace the cached snapshot. */
	refresh(): Promise<SchemaSnapshot>;
	/** Release anything the lane opened. Call at connector shutdown. */
	close(): Promise<void>;
};

export const createDatabaseLane = (input: {
	database: unknown;
	schemaIR?: SenlySchemaTables | null | undefined;
	readOnly: boolean;
	/** Per-statement budget; defaults to the lane's own. */
	statementTimeoutMs?: number | undefined;
}): DatabaseLane => {
	const senlyTables = new Set(
		(input.schemaIR?.tables ?? []).map((table) => table.name),
	);

	let executor: SqlExecutor | null = null;
	const connect = (): SqlExecutor =>
		(executor ??= resolveSqlExecutor(
			input.database,
			input.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS,
		));

	// `runQuery` drops an entry when it sends `commit`, so a late cancel answers `cancelled: false` instead of aborting a later run with the same id.
	const running = new Map<string, AbortController>();

	// Lane-owned because the confirmation arrives in a second request.
	const confirmations: ConfirmationMap = new Map();

	// Runs still holding a connection, including one already committing.
	let inFlight = 0;

	let captured: Promise<SchemaSnapshot> | null = null;

	// Null until the first capture lands, since there is no schema to hash before then.
	let served: ServedSchema | null = null;

	const capture = (): Promise<SchemaSnapshot> => {
		const pending = (async () => {
			const sql = connect();
			const dialect = sql.dialect;
			const tables = await introspectPostgres(sql, senlyTables);
			return {
				dialect,
				tables,
				capturedAt: new Date().toISOString(),
				readOnly: input.readOnly,
				schemaHash: schemaHashOf(dialect, tables),
			} satisfies SchemaSnapshot;
		})();
		captured = pending;
		// Publish only while this is still the memoized capture, so an older `schema()` racing a `refresh` cannot overwrite it.
		// The trailing catch keeps the failure from surfacing twice; callers already see it on `pending`.
		pending
			.then((snapshot) => {
				if (captured === pending) {
					served = { snapshot, schemaHash: snapshot.schemaHash };
				}
			})
			.catch(() => undefined);
		// Drop a failed capture so the next request re-introspects instead of replaying the failure.
		pending.catch(() => {
			if (captured === pending) captured = null;
		});
		return pending;
	};

	const schema = (): Promise<SchemaSnapshot> => captured ?? capture();

	return {
		schema,
		refresh: capture,
		rows: async (query) => readRows(connect(), await schema(), query),
		count: async (query) => countRows(connect(), await schema(), query),
		query: async (request) => {
			if (running.has(request.runId)) {
				throw new StudioDatabaseError(
					"invalid_query",
					`a console run with id ${request.runId} is already in flight.`,
				);
			}
			// The client's single-run guard covers one tab only, and a run past `commit` still holds its connection, so this counts apart from `running`.
			if (inFlight >= QUERY_RUNS_MAX) {
				throw new StudioDatabaseError(
					"invalid_query",
					`the console already has ${inFlight} runs in flight; it runs at most ${QUERY_RUNS_MAX} at a time, because each one holds a connection of this app's pool.`,
				);
			}
			const controller = new AbortController();
			running.set(request.runId, controller);
			inFlight += 1;
			// Delete only this run's entry: after `onUncancellable`, another run may already hold the same id.
			const release = (): void => {
				if (running.get(request.runId) === controller) {
					running.delete(request.runId);
				}
			};
			try {
				// The console sets its own `statement_timeout`, so the executor's budget applies only to explorer reads and the out-of-band cancel.
				return await runQuery({
					executor: connect(),
					request,
					signal: controller.signal,
					onUncancellable: release,
					confirmations,
					readOnly: input.readOnly,
					// Not awaited, so a run does not pay for introspection; with no served schema the provider throws and no confirmation can bind.
					schemaHashProvider: () => currentSchemaHash(served),
				});
			} finally {
				inFlight -= 1;
				release();
			}
		},
		cancel: async (runId) => {
			const controller = running.get(runId);
			controller?.abort();
			return { cancelled: controller !== undefined };
		},
		close: async () => {
			// Shutdown must not leave a statement running on a connection it is about to release.
			for (const controller of running.values()) controller.abort();
			running.clear();
			const open = executor;
			executor = null;
			captured = null;
			served = null;
			await open?.close?.();
		},
	};
};
