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
 * The hash of the schema the lane is currently serving. Write confirmations
 * are issued under this value and re-checked against it, so the provider a
 * run hands to `runQuery` answers with the one thing drift needs to know:
 * what `/schema` is answering with right now.
 *
 * Throws when no capture has answered yet — a write document run against a
 * lane nobody has ever asked for a schema, which the console's own flow
 * cannot produce (its page loads `/schema` before anything runs).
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
 * md5 over the snapshot's schema content, which is the part a migration can
 * move. Two wire fields sit deliberately outside the hash: `capturedAt` is
 * the wall clock of the pass, and a refresh of an unchanged database is not
 * drift; `readOnly` is a connector flag whose flip the handshake refuses as
 * `read_only_connector`, not as schema movement. Key order needs no
 * canonicalizing pass — this module and `introspectPostgres` assemble the
 * snapshot from fixed object literals, so `JSON.stringify` walks the same
 * order on every build.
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
	 * One controller per cancellable console run. This map is the only thing
	 * that makes `/cancel` addressable, and an entry never outlives the window
	 * in which a cancel can still stop the run: `runQuery` drops it when it
	 * sends `commit`, and the `finally` covers every other way a run ends. So
	 * a click that lands too late reports `cancelled: false` instead of
	 * promising a cancellation nothing can deliver — or aborting the next run
	 * that reuses the id.
	 */
	const running = new Map<string, AbortController>();

	/**
	 * Write confirmations this lane has issued, keyed by token. Lane-owned,
	 * not run-owned: the confirm is a second request, so a token must outlive
	 * the preview that minted it — and never the lane, since a token from a
	 * dead connector should confirm nothing. `createConfirmation` sweeps the
	 * expired tail, so the map stays bounded by the TTL window.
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
			// Every run pins one connection of the app's pool for its whole
			// document, and the client's single-run guard is a `useRef` in one
			// tab: two tabs, or any script holding the pairing token, otherwise
			// start runs until the app itself cannot get a connection — and the
			// out-of-band cancel, which needs a connection of its own, is the
			// first thing that stops working. Counted separately from
			// `running`, which holds only the runs a cancel can still stop: a
			// run that has reached its `commit` is no longer cancellable but is
			// still holding the connection this cap is about.
			if (inFlight >= QUERY_RUNS_MAX) {
				throw new StudioDatabaseError(
					"invalid_query",
					`the console already has ${inFlight} runs in flight; it runs at most ${QUERY_RUNS_MAX} at a time, because each one holds a connection of this app's pool.`,
				);
			}
			const controller = new AbortController();
			running.set(request.runId, controller);
			inFlight += 1;
			// Only ever this run's own entry. `onUncancellable` drops it before
			// the commit, so a second run may legitimately claim the same id in
			// the gap before this one settles, and a `finally` that deleted by
			// id alone would take the second run's controller with it — leaving
			// a run nothing can cancel and a `/cancel` that answers `false`.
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
					// The hash of the schema the connector is serving right
					// now — deliberately NOT awaited into existence here: a
					// run must not pay an introspection pass (five
					// connections of the app's pool) just to start, and the
					// console's page always loads `/schema` before anything
					// runs. A write document against a lane nobody ever
					// asked for a schema makes the provider throw, which is
					// the run's signal that there is no served schema to
					// bind a confirmation to.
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
