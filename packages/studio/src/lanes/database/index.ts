/**
 * The connector's database lane: one object per connector run that owns the
 * driver handle, the captured schema snapshot, and the read paths over both.
 *
 * The executor is resolved lazily. An app that booted Senly with an adapter
 * factory has no readable driver, and that must degrade to a `no_sql_access`
 * response from this lane — never to a connector that refuses to start.
 */
import type {
	CancelResult,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
} from "./contract";
import { StudioDatabaseError } from "./errors";
import { resolveSqlExecutor, STATEMENT_TIMEOUT_MS } from "./executor";
import type { SqlExecutor } from "./executor";
import { introspectPostgres } from "./introspect";
import { countRows, readRows } from "./read";
import type { CountQuery } from "./read";
import { runQuery } from "./run";

export type { CountQuery } from "./read";

/**
 * The shape the lane needs from `senly.$schema` (a compiled `SchemaIR`): the
 * declared table names, which is what marks a table as Senly-owned.
 */
export type SenlySchemaTables = {
	tables?: ReadonlyArray<{ name: string }> | undefined;
};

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

	let captured: Promise<SchemaSnapshot> | null = null;

	const capture = (): Promise<SchemaSnapshot> => {
		const pending = (async () => {
			const sql = connect();
			return {
				dialect: sql.dialect,
				tables: await introspectPostgres(sql, senlyTables),
				capturedAt: new Date().toISOString(),
				readOnly: input.readOnly,
			};
		})();
		captured = pending;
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
			const controller = new AbortController();
			running.set(request.runId, controller);
			try {
				// The console sets its own `statement_timeout` inside the run, so
				// the executor's per-statement budget applies only to the
				// explorer's reads and to the out-of-band cancel.
				return await runQuery({
					executor: connect(),
					request,
					signal: controller.signal,
					onUncancellable: () => running.delete(request.runId),
				});
			} finally {
				running.delete(request.runId);
			}
		},
		cancel: async (runId) => {
			const controller = running.get(runId);
			controller?.abort();
			return { cancelled: controller !== undefined };
		},
		close: async () => {
			// A connector shutting down must not leave a statement running on a
			// connection it is about to release.
			for (const controller of running.values()) controller.abort();
			running.clear();
			const open = executor;
			executor = null;
			captured = null;
			await open?.close?.();
		},
	};
};
