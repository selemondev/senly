/**
 * The connector's database lane: one object per connector run that owns the
 * driver handle, the captured schema snapshot, and the read paths over both.
 *
 * The executor is resolved lazily. An app that booted Senly with an adapter
 * factory has no readable driver, and that must degrade to a `no_sql_access`
 * response from this lane — never to a connector that refuses to start.
 */
import type { RowCount, RowsPage, RowsQuery, SchemaSnapshot } from "./contract";
import { resolveSqlExecutor, STATEMENT_TIMEOUT_MS } from "./executor";
import type { SqlExecutor } from "./executor";
import { introspectPostgres } from "./introspect";
import { countRows, readRows } from "./read";
import type { CountQuery } from "./read";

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
		close: async () => {
			const open = executor;
			executor = null;
			captured = null;
			await open?.close?.();
		},
	};
};
