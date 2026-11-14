import type { EventEmitter } from "node:events";

import { StudioDatabaseError, toDatabaseError } from "./errors";
import type { SqlExecutor, SqlStatementResult } from "./executor";

type MysqlField = { name: string };

type MysqlCore = {
	query(options: Record<string, unknown>): EventEmitter;
};

type MysqlLease = {
	connection: MysqlCore;
	release(): void;
	execute(
		options: Record<string, unknown>,
	): Promise<[unknown, MysqlField[] | undefined]>;
};

export type MysqlPool = {
	getConnection(): Promise<MysqlLease>;
};

type MysqlOutcome = {
	rows: unknown[];
	fields: readonly MysqlField[];
	affectedRows: number | null;
	resultSets: number;
};

type RunOptions = { rowsAsArray: boolean; maxRows?: number | undefined };

const WIRE_VALUES = {
	dateStrings: true,
	supportBigNumbers: true,
	bigNumberStrings: true,
} as const;

const PARSE_ERROR = "ER_PARSE_ERROR";

const affectedOf = (header: unknown): number | null => {
	if (!(header instanceof Object) || !("affectedRows" in header)) return null;
	return typeof header.affectedRows === "number" ? header.affectedRows : null;
};

const stream = (
	lease: MysqlLease,
	sql: string,
	options: RunOptions,
): Promise<MysqlOutcome> => {
	const { promise, resolve, reject } = Promise.withResolvers<MysqlOutcome>();
	const cap = options.maxRows ?? Number.POSITIVE_INFINITY;
	const rows: unknown[] = [];
	let fields: readonly MysqlField[] = [];
	let affectedRows: number | null = null;
	let resultSets = 0;
	let acknowledgement = false;

	const query = lease.connection.query({
		sql,
		rowsAsArray: options.rowsAsArray,
		...WIRE_VALUES,
	});
	query.on("error", reject);
	query.on("fields", (received: readonly MysqlField[] | undefined) => {
		resultSets += 1;
		acknowledgement = received === undefined;
		if (received !== undefined && resultSets === 1) fields = received;
	});
	query.on("result", (row: unknown) => {
		if (acknowledgement) {
			affectedRows = affectedOf(row);
			return;
		}
		if (rows.length < cap) rows.push(row);
	});
	query.on("end", () => resolve({ rows, fields, affectedRows, resultSets }));
	return promise;
};

const prepared = async (
	lease: MysqlLease,
	sql: string,
	params: readonly unknown[],
	options: RunOptions,
): Promise<MysqlOutcome> => {
	const [result, fields] = await lease.execute({
		sql,
		values: [...params],
		rowsAsArray: options.rowsAsArray,
		...WIRE_VALUES,
	});
	if (Array.isArray(result)) {
		return {
			rows: result,
			fields: fields ?? [],
			affectedRows: null,
			resultSets: 1,
		};
	}
	return {
		rows: [],
		fields: [],
		affectedRows: affectedOf(result),
		resultSets: 1,
	};
};

const run = (
	lease: MysqlLease,
	sql: string,
	params: readonly unknown[],
	options: RunOptions,
): Promise<MysqlOutcome> =>
	params.length > 0
		? prepared(lease, sql, params, options)
		: stream(lease, sql, options);

const refusesSecondCommand = async (lease: MysqlLease): Promise<boolean> => {
	try {
		const outcome = await stream(lease, "select 1; select 2", {
			rowsAsArray: true,
		});
		return outcome.resultSets <= 1;
	} catch (error) {
		if (
			error instanceof Object &&
			"code" in error &&
			error.code === PARSE_ERROR
		) {
			return true;
		}
		throw error;
	}
};

const unguardedPool = (): StudioDatabaseError =>
	new StudioDatabaseError(
		"console_unavailable",
		"this app's mysql2 pool accepts a two-command statement, so the console would trust its own statement splitter alone. Nothing was sent. Create the pool without `multipleStatements` to use the console.",
	);

const asResult = (outcome: MysqlOutcome): SqlStatementResult => ({
	rows: outcome.rows as unknown[][],
	fields: outcome.fields,
	affectedCount: outcome.affectedRows,
});

export const mysqlExecutor = (
	pool: MysqlPool,
	timeoutMs: number,
): SqlExecutor => {
	let singleCommand: boolean | null = null;

	const leased = async <T>(
		use: (lease: MysqlLease) => Promise<T>,
	): Promise<T> => {
		const lease = await pool.getConnection();
		try {
			return await use(lease);
		} finally {
			lease.release();
		}
	};

	return {
		dialect: "mysql",
		query: async <T>(text: string, params: readonly unknown[]) => {
			const budget = Math.max(1, Math.floor(timeoutMs));
			try {
				return await leased(async (lease) => {
					const control = (sql: string) =>
						stream(lease, sql, { rowsAsArray: true });
					await control("start transaction read only");
					try {
						await control(`set session max_execution_time = ${budget}`);
						const result = await run(lease, text, params, {
							rowsAsArray: false,
						});
						await control("commit");
						return { rows: result.rows as T[] };
					} catch (error) {
						await control("rollback").catch(() => undefined);
						throw error;
					} finally {
						await control("set session max_execution_time = default").catch(
							() => undefined,
						);
					}
				});
			} catch (error) {
				throw toDatabaseError(error);
			}
		},
		session: async (use) => {
			try {
				return await leased(async (lease) => {
					try {
						return await use(async (text, params, options) => {
							if (options?.simple !== true) {
								singleCommand ??= await refusesSecondCommand(lease);
								if (!singleCommand) throw unguardedPool();
							}
							return asResult(
								await run(lease, text, params, {
									rowsAsArray: true,
									maxRows: options?.maxRows,
								}),
							);
						});
					} catch (error) {
						await stream(lease, "rollback", { rowsAsArray: true }).catch(
							() => undefined,
						);
						throw error;
					}
				});
			} catch (error) {
				throw toDatabaseError(error);
			}
		},
	};
};
