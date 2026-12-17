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
import { introspectMysql } from "./introspect-mysql";
import { countRows, readRows } from "./read";
import type { CountQuery } from "./read";
import { runQuery } from "./run";
import type { ConfirmationMap } from "./run";

export type { CountQuery } from "./read";

export type SenlySchemaTables = {
	tables?: ReadonlyArray<{ name: string }> | undefined;
};

export type ServedSchema = {
	snapshot: SchemaSnapshot;
	schemaHash: string;
};

export const currentSchemaHash = (served: ServedSchema | null): string => {
	if (served === null) {
		throw new Error(
			"the database lane was asked for a schema hash before it captured a schema",
		);
	}
	return served.schemaHash;
};

const schemaHashOf = (dialect: DatabaseDialect, tables: TableMeta[]): string =>
	createHash("md5").update(JSON.stringify({ dialect, tables })).digest("hex");

export type DatabaseLane = {
	schema(): Promise<SchemaSnapshot>;
	rows(query: RowsQuery): Promise<RowsPage>;
	count(query: CountQuery): Promise<RowCount>;
	query(request: QueryRequest): Promise<QueryResult>;
	cancel(runId: string): Promise<CancelResult>;
	refresh(): Promise<SchemaSnapshot>;
	close(): Promise<void>;
};

export const createDatabaseLane = (input: {
	database: unknown;
	schemaIR?: SenlySchemaTables | null | undefined;
	readOnly: boolean;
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

	const running = new Map<string, AbortController>();

	const confirmations: ConfirmationMap = new Map();

	let inFlight = 0;

	let captured: Promise<SchemaSnapshot> | null = null;

	let served: ServedSchema | null = null;

	const capture = (): Promise<SchemaSnapshot> => {
		const pending = (async () => {
			const sql = connect();
			const dialect = sql.dialect;
			const tables = await (dialect === "mysql"
				? introspectMysql(sql, senlyTables)
				: introspectPostgres(sql, senlyTables));
			return {
				dialect,
				tables,
				capturedAt: new Date().toISOString(),
				readOnly: input.readOnly,
				schemaHash: schemaHashOf(dialect, tables),
			} satisfies SchemaSnapshot;
		})();
		captured = pending;
		pending
			.then((snapshot) => {
				if (captured === pending) {
					served = { snapshot, schemaHash: snapshot.schemaHash };
				}
			})
			.catch(() => undefined);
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
			if (inFlight >= QUERY_RUNS_MAX) {
				throw new StudioDatabaseError(
					"invalid_query",
					`the console already has ${inFlight} runs in flight; it runs at most ${QUERY_RUNS_MAX} at a time, because each one holds a connection of this app's pool.`,
				);
			}
			const controller = new AbortController();
			running.set(request.runId, controller);
			inFlight += 1;
			const release = (): void => {
				if (running.get(request.runId) === controller) {
					running.delete(request.runId);
				}
			};
			try {
				return await runQuery({
					executor: connect(),
					request,
					signal: controller.signal,
					onUncancellable: release,
					confirmations,
					readOnly: input.readOnly,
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
