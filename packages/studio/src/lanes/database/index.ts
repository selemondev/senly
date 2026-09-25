/**
 * The connector's database lane: one object per connector run that owns the
 * driver handle, the captured schema snapshot, and the read paths over both.
 *
 * The executor is resolved lazily. An app that booted Senly with an adapter
 * factory has no readable driver, and that must degrade to a `no_sql_access`
 * response from this lane — never to a connector that refuses to start.
 */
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

/**
 * The shape the lane needs from `senly.$schema` (a compiled `SchemaIR`): the
 * declared table names, which is what marks a table as Senly-owned.
 */
export type SenlySchemaTables = {
	tables?: ReadonlyArray<{ name: string }> | undefined;
};

/**
 * The snapshot the lane is serving, paired with the hash bound to it.
 * Written only by the capture the lane still memoizes, so the hash and the
 * snapshot it names can never disagree.
 */
export type ServedSchema = {
	snapshot: SchemaSnapshot;
	schemaHash: string;
};

/**
 * The hash of the schema the lane is currently serving; write confirmations are
 * issued under it and re-checked against it. Throws when no capture has
 * answered yet, which the console cannot produce: its page loads `/schema`
 * before anything runs.
 */
export const currentSchemaHash = (served: ServedSchema | null): string => {
	if (served === null) {
		throw new Error(
			"the database lane was asked for a schema hash before it captured a schema",
		);
	}
	return served.schemaHash;
};

/**
 * md5 over the snapshot's schema content, the part a migration can move.
 * `capturedAt` stays outside because a refresh of an unchanged database is not
 * drift, and `readOnly` because its flip is refused as `read_only_connector`.
 * Key order is stable because the snapshot is built from fixed object literals.
 */
const schemaHashOf = (dialect: DatabaseDialect, tables: TableMeta[]): string =>
	createHash("md5").update(JSON.stringify({ dialect, tables })).digest("hex");

export type DatabaseLane = {
	/** The cached snapshot, captured on first use. */
	schema(): Promise<SchemaSnapshot>;
	rows(query: RowsQuery): Promise<RowsPage>;
	count(query: CountQuery): Promise<RowCount>;
	/**
	 * Run a console document. The request's `runId` is the only handle
	 * {@link DatabaseLane.cancel} has, and it is live only while the run can
	 * still be stopped — up to the `commit` that ends its transaction.
	 */
	query(request: QueryRequest): Promise<QueryResult>;
	/**
	 * Stop a run in flight. `cancelled: true` means this run will reject with
	 * `cancelled`; `false` means there was nothing left to stop.
	 */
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

	/**
	 * One controller per cancellable console run, and the only thing that makes
	 * `/cancel` addressable. `runQuery` drops an entry when it sends `commit`,
	 * so a late click reports `cancelled: false` instead of aborting the next
	 * run that reuses the id.
	 */
	const running = new Map<string, AbortController>();

	/**
	 * Write confirmations this lane has issued, keyed by token. Lane-owned
	 * because the confirm is a second request; `createConfirmation` sweeps the
	 * expired tail.
	 */
	const confirmations: ConfirmationMap = new Map();

	/**
	 * Runs holding a connection right now, including one past its cancel
	 * window and still committing. See {@link QUERY_RUNS_MAX}.
	 */
	let inFlight = 0;

	let captured: Promise<SchemaSnapshot> | null = null;

	/**
	 * The last capture that answered, with the hash of what it captured.
	 * `null` until the first one lands: until then the lane is serving no
	 * schema at all, and there is nothing honest to hash.
	 */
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
		// Publish the pair only while this is still the memoized capture: a
		// `refresh` racing an older `schema()` must not let the older pass
		// overwrite the newer one's snapshot-and-hash pair. The trailing
		// swallow keeps a failed capture from surfacing twice — the failure
		// itself travels on `pending`, which every caller awaits.
		pending
			.then((snapshot) => {
				if (captured === pending) {
					served = { snapshot, schemaHash: snapshot.schemaHash };
				}
			})
			.catch(() => undefined);
		// A failed capture must not stick: the next request re-introspects
		// instead of replaying the failure forever.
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
			// Every run pins a connection of the app's pool, and the client's
			// single-run guard covers one tab only. Counted apart from `running`:
			// a run past its `commit` can no longer be cancelled but still holds
			// its connection.
			if (inFlight >= QUERY_RUNS_MAX) {
				throw new StudioDatabaseError(
					"invalid_query",
					`the console already has ${inFlight} runs in flight; it runs at most ${QUERY_RUNS_MAX} at a time, because each one holds a connection of this app's pool.`,
				);
			}
			const controller = new AbortController();
			running.set(request.runId, controller);
			inFlight += 1;
			// Only this run's own entry: once `onUncancellable` drops it, a second
			// run may claim the same id, and deleting by id alone would take that
			// run's controller with it.
			const release = (): void => {
				if (running.get(request.runId) === controller) {
					running.delete(request.runId);
				}
			};
			try {
				// The console sets its own `statement_timeout` inside the run, so
				// the executor's per-statement budget applies only to the
				// explorer's reads and to the out-of-band cancel.
				return await runQuery({
					executor: connect(),
					request,
					signal: controller.signal,
					onUncancellable: release,
					confirmations,
					readOnly: input.readOnly,
					// Deliberately not awaited: a run must not pay an introspection
					// pass just to start. With no served schema the provider throws,
					// so no confirmation can bind to one.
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
			// A connector shutting down must not leave a statement running on
			// a connection it is about to release.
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
