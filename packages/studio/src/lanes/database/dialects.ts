import * as z from "zod";

import type { DatabaseDialect } from "./contract";
import { isOwnSession, OWN_TRANSACTION_COLUMN } from "./executor";
import type { SqlStatement, SqlStatementResult } from "./executor";

export type SessionProbe = { own: boolean; pid: number | null };

export type DialectOps = {
	serverWriteTimeout: boolean;
	probe(statement: SqlStatement): Promise<SessionProbe>;
	beginRead(
		statement: SqlStatement,
		input: { timeoutMs: number; rowLimit: number },
	): Promise<void>;
	setReadTimeout(statement: SqlStatement, timeoutMs: number): Promise<void>;
	endRead(statement: SqlStatement): Promise<void>;
	readRows(
		statement: SqlStatement,
		input: { sql: string; rowLimit: number },
	): Promise<SqlStatementResult>;
	beginWrite(statement: SqlStatement, timeoutMs: number): Promise<void>;
	endWrite(statement: SqlStatement): Promise<void>;
	cancel(statement: SqlStatement, pid: number): Promise<void>;
};

const CURSOR = '"senly_studio_cursor"';

const PG_PROBE = `select pg_backend_pid() as pid, ${OWN_TRANSACTION_COLUMN}`;

const pidSchema = z.object({ pid: z.coerce.number().int() });

const probeRow = (result: SqlStatementResult): Record<string, unknown> => {
	const row = result.rows[0] ?? [];
	return Object.fromEntries(
		result.fields.map((field, index) => [field.name, row[index]]),
	);
};

const pidOf = (row: Record<string, unknown>): number | null => {
	const parsed = pidSchema.safeParse(row);
	return parsed.success ? parsed.data.pid : null;
};

const ignore = (): undefined => undefined;

const postgresOps: DialectOps = {
	serverWriteTimeout: true,
	probe: async (statement) => {
		const fence = probeRow(await statement(PG_PROBE, [], { simple: true }));
		return { own: isOwnSession(fence), pid: pidOf(fence) };
	},
	beginRead: async (statement, input) => {
		await statement("set default_transaction_read_only = on", []);
		await statement("begin read only", []);
		await statement(`set local statement_timeout = ${input.timeoutMs}`, []);
	},
	setReadTimeout: async (statement, timeoutMs) => {
		await statement(`set local statement_timeout = ${timeoutMs}`, []);
	},
	endRead: async (statement) => {
		await statement("reset statement_timeout", []).catch(ignore);
		await statement("reset default_transaction_read_only", []).catch(ignore);
	},
	readRows: async (statement, input) => {
		await statement(`declare ${CURSOR} no scroll cursor for ${input.sql}`, []);
		try {
			return await statement(
				`fetch forward ${input.rowLimit + 1} from ${CURSOR}`,
				[],
			);
		} finally {
			await statement(`close ${CURSOR}`, []).catch(ignore);
		}
	},
	beginWrite: async (statement, timeoutMs) => {
		await statement(`set statement_timeout = ${timeoutMs}`, []);
	},
	endWrite: async (statement) => {
		await statement("reset statement_timeout", []).catch(ignore);
	},
	cancel: async (statement, pid) => {
		await statement("select pg_cancel_backend($1)", [pid]);
	},
};

const MYSQL_PROBE = "select connection_id() as pid";

// Trade-off: a connection leased from a mysql2 pool is idle, so it cannot be inside another transaction, and MySQL offers no cheap way to ask.
const mysqlOps: DialectOps = {
	serverWriteTimeout: false,
	probe: async (statement) => {
		const fence = probeRow(await statement(MYSQL_PROBE, [], { simple: true }));
		return { own: true, pid: pidOf(fence) };
	},
	beginRead: async (statement, input) => {
		await statement("start transaction read only", []);
		await statement(`set session max_execution_time = ${input.timeoutMs}`, []);
		await statement(`set session sql_select_limit = ${input.rowLimit + 1}`, []);
	},
	setReadTimeout: async (statement, timeoutMs) => {
		await statement(`set session max_execution_time = ${timeoutMs}`, []);
	},
	endRead: async (statement) => {
		await statement("set session max_execution_time = default", []).catch(
			ignore,
		);
		await statement("set session sql_select_limit = default", []).catch(ignore);
	},
	readRows: (statement, input) =>
		statement(input.sql, [], { maxRows: input.rowLimit + 1 }),
	beginWrite: async () => undefined,
	endWrite: async () => undefined,
	cancel: async (statement, pid) => {
		await statement(`kill query ${Math.trunc(pid)}`, []);
	},
};

export const opsFor = (dialect: DatabaseDialect): DialectOps =>
	dialect === "mysql" ? mysqlOps : postgresOps;
