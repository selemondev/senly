import * as z from "zod";

import type { DatabaseDialect } from "./contract";
import { sqlStateOf, StudioDatabaseError, toDatabaseError } from "./errors";
import { mysqlExecutor } from "./mysql-executor";
import type { MysqlPool } from "./mysql-executor";

export type SqlExecutor = {
	dialect: DatabaseDialect;
	query<T>(text: string, params: readonly unknown[]): Promise<{ rows: T[] }>;
	session<T>(run: (statement: SqlStatement) => Promise<T>): Promise<T>;
	close?(): Promise<void>;
};

export type SqlStatementResult = {
	rows: unknown[][];
	fields: readonly { name: string; dataTypeID?: number }[];
	affectedCount?: number | null;
};

export type SqlStatement = (
	text: string,
	params: readonly unknown[],
	options?: { simple?: boolean; maxRows?: number | undefined },
) => Promise<SqlStatementResult>;

export const STATEMENT_TIMEOUT_MS = 5000;

type QueryRows = {
	rows?: unknown[];
	fields?: readonly { name: string; dataTypeID?: number }[];
	rowCount?: number | null;
};

export const OWN_TRANSACTION_COLUMN =
	"(transaction_timestamp() = statement_timestamp()) as own";

const ownSessionRowSchema = z.object({ own: z.literal(true) });

export const isOwnSession = (row: unknown): boolean =>
	ownSessionRowSchema.safeParse(row).success;

export const inheritedTransaction = (): StudioDatabaseError =>
	new StudioDatabaseError(
		"query_failed",
		"this connection arrived inside a transaction the lane did not open: running here would put the read inside the app's transaction, and ending it would commit or discard work that is not the lane's. Nothing was sent.",
	);

type RunStatement = (
	text: string,
	params: readonly unknown[],
	rowMode?: "array",
	simple?: boolean,
) => Promise<QueryRows>;

type WithConnection = <T>(
	run: (statement: RunStatement) => Promise<T>,
) => Promise<T>;

// STRUCTURAL: Foreign pg-types parser callback returns arbitrary decoded column values; Studio forwards the function without invoking it.
type TypeParser = (value: string) => unknown;

type TypeParsers = {
	getTypeParser(oid: number, format?: string): TypeParser;
};

type PgQuery = {
	text: string;
	values: readonly unknown[];
	queryMode?: "extended";
	rowMode?: "array";
	types?: TypeParsers;
};

type PgClientLike = {
	query(query: PgQuery): Promise<QueryRows>;
	release(): void;
	getTypeParser?: TypeParsers["getTypeParser"];
};
type PgPoolLike = { connect(): Promise<PgClientLike> };

const DATE_OID = 1082;
const DATE_ARRAY_OID = 1182;
const TEXT_OID = 25;
const TEXT_ARRAY_OID = 1009;

const datesAsText = (client: PgClientLike): TypeParsers | undefined => {
	const parserOf = client.getTypeParser?.bind(client);
	if (parserOf === undefined) return undefined;
	return {
		getTypeParser: (oid, format) =>
			parserOf(
				oid === DATE_OID
					? TEXT_OID
					: oid === DATE_ARRAY_OID
						? TEXT_ARRAY_OID
						: oid,
				format,
			),
	};
};

type ExtendedQueryConfig = { text: string; queryMode: "extended" };

type CompiledQueryLike = {
	sql: string | ExtendedQueryConfig;
	parameters: readonly unknown[];
	query: {
		kind: "RawNode";
		sqlFragments: readonly string[];
		parameters: readonly unknown[];
	};
	queryId: { queryId: string };
};

type ConnectionLike = {
	executeQuery(query: CompiledQueryLike): Promise<QueryRows>;
};

type KyselyLike = ConnectionLike & {
	connection(): {
		execute<T>(run: (connected: KyselyLike) => Promise<T>): Promise<T>;
	};
};

type DriverLike = {
	init?(): Promise<void>;
	acquireConnection(): Promise<ConnectionLike>;
	releaseConnection(connection: ConnectionLike): Promise<void>;
	destroy?(): Promise<void>;
};

type DialectLike = { createDriver(): DriverLike };

const compileRaw = (
	sql: CompiledQueryLike["sql"],
	parameters: readonly unknown[],
): CompiledQueryLike => ({
	sql,
	parameters,
	query: {
		kind: "RawNode",
		sqlFragments: [sql instanceof Object ? sql.text : sql],
		parameters: [],
	},
	queryId: { queryId: "senly-studio" },
});

type CallbackMysqlPool = {
	getConnection: unknown;
	promise(): MysqlPool;
};

const isPgPool = (value: unknown): value is PgPoolLike =>
	value instanceof Object &&
	"connect" in value &&
	value.connect instanceof Function;

const isKysely = (value: unknown): value is KyselyLike =>
	value instanceof Object &&
	"executeQuery" in value &&
	value.executeQuery instanceof Function &&
	"connection" in value &&
	value.connection instanceof Function;

const isKyselyHolder = (value: unknown): value is { db: KyselyLike } =>
	value instanceof Object && "db" in value && isKysely(value.db);

const isDialect = (value: unknown): value is DialectLike =>
	value instanceof Object &&
	"createDriver" in value &&
	value.createDriver instanceof Function;

const isDialectHolder = (value: unknown): value is { dialect: DialectLike } =>
	value instanceof Object && "dialect" in value && isDialect(value.dialect);

const isCallbackMysqlPool = (value: unknown): value is CallbackMysqlPool =>
	value instanceof Object &&
	"getConnection" in value &&
	value.getConnection instanceof Function &&
	"promise" in value &&
	value.promise instanceof Function;

const isMysqlPool = (value: unknown): value is MysqlPool =>
	value instanceof Object &&
	"getConnection" in value &&
	value.getConnection instanceof Function;

const readOnly = (
	withConnection: WithConnection,
	timeoutMs: number,
): SqlExecutor["query"] => {
	const budget = Math.max(1, Math.floor(timeoutMs));
	return async <T>(text: string, params: readonly unknown[]) => {
		try {
			return await withConnection(async (run) => {
				const statement: RunStatement = (sql, values) =>
					run(sql, values, undefined, true);
				const probe = await statement(`select ${OWN_TRANSACTION_COLUMN}`, []);
				if (!isOwnSession(probe.rows?.[0])) throw inheritedTransaction();
				await statement("begin read only", []);
				try {
					await statement(`set local statement_timeout = ${budget}`, []);
					const result = await statement(text, params);
					await statement("commit", []);
					// SAFETY: Caller supplies the row shape T matching the SQL projection executed above.
					return { rows: (result.rows ?? []) as T[] };
				} catch (error) {
					await statement("rollback", []).catch(() => undefined);
					throw error;
				}
			});
		} catch (error) {
			throw toDatabaseError(error);
		}
	};
};

const isRowTuple = (row: unknown): row is unknown[] => Array.isArray(row);

const positional = (
	result: QueryRows,
): Pick<SqlStatementResult, "rows" | "fields"> => {
	const rows = result.rows ?? [];
	if (rows.every(isRowTuple)) {
		return { rows, fields: result.fields ?? [] };
	}
	const first = rows[0];
	const names = first instanceof Object ? Object.keys(first) : [];
	return {
		rows: rows.map((row) => {
			if (!(row instanceof Object)) return names.map(() => undefined);
			const entries = new Map(Object.entries(row));
			return names.map((name) => entries.get(name));
		}),
		fields: names.map((name) => ({ name })),
	};
};

const asStatement =
	(run: RunStatement): SqlStatement =>
	async (text, params, options) => {
		const result = await run(text, params, "array", options?.simple === true);
		return { ...positional(result), affectedCount: result.rowCount ?? null };
	};

const SYNTAX_ERROR = "42601";

const refusesSecondCommand = async (
	statement: RunStatement,
): Promise<boolean> => {
	try {
		await statement("select 1; select 2", []);
		return false;
	} catch (error) {
		if (
			sqlStateOf(error) === SYNTAX_ERROR ||
			(error instanceof Error && error.message.includes("multiple commands"))
		) {
			return true;
		}
		throw error;
	}
};

const unguardedDriver = (): StudioDatabaseError =>
	new StudioDatabaseError(
		"console_unavailable",
		"this app's database driver sent a two-command statement through as one text instead of refusing it, so the console would trust its own statement splitter alone. Nothing was sent. Pass a `pg` Pool to the `database` option in `createSenly` to use the console.",
	);

const executorOver = (
	withConnection: WithConnection,
	timeoutMs: number,
): SqlExecutor => {
	let singleCommand: boolean | null = null;
	return {
		dialect: "postgres",
		query: readOnly(withConnection, timeoutMs),
		session: async (run) => {
			try {
				return await withConnection(async (statement) => {
					const guarded: RunStatement = async (
						text,
						params,
						rowMode,
						simple,
					) => {
						if (simple !== true) {
							singleCommand ??= await refusesSecondCommand(statement);
							if (!singleCommand) throw unguardedDriver();
						}
						return statement(text, params, rowMode, simple);
					};
					try {
						return await run(asStatement(guarded));
					} catch (error) {
						await statement("rollback", []).catch(() => undefined);
						throw error;
					}
				});
			} catch (error) {
				throw toDatabaseError(error);
			}
		},
	};
};

const poolExecutor = (pool: PgPoolLike, timeoutMs: number): SqlExecutor =>
	executorOver(async (run) => {
		const client = await pool.connect();
		const types = datesAsText(client);
		try {
			return await run((text, params, rowMode, simple) => {
				const query: PgQuery = { text, values: params };
				if (simple !== true) query.queryMode = "extended";
				if (rowMode !== undefined) query.rowMode = rowMode;
				if (types !== undefined) query.types = types;
				return client.query(query);
			});
		} finally {
			client.release();
		}
	}, timeoutMs);

// Trade-off: a pg driver behind Kysely receives the config object as the query, the only way to set queryMode through it, and a driver that ignores it is refused by the two-command probe.
const kyselyExecutor = (kysely: KyselyLike, timeoutMs: number): SqlExecutor =>
	executorOver(
		(run) =>
			kysely
				.connection()
				.execute((connected) =>
					run((text, params, _rowMode, simple) =>
						connected.executeQuery(
							compileRaw(
								simple === true ? text : { text, queryMode: "extended" },
								params,
							),
						),
					),
				),
		timeoutMs,
	);

const dialectExecutor = (
	dialect: DialectLike,
	timeoutMs: number,
): SqlExecutor => {
	const driver = dialect.createDriver();
	let started: Promise<void> | null = null;
	const start = (): Promise<void> =>
		(started ??= Promise.resolve(driver.init?.()).then(() => undefined));

	return {
		...executorOver(async (run) => {
			await start();
			const connection = await driver.acquireConnection();
			try {
				return await run((text, params, _rowMode, simple) =>
					connection.executeQuery(
						compileRaw(
							simple === true ? text : { text, queryMode: "extended" },
							params,
						),
					),
				);
			} finally {
				await driver.releaseConnection(connection);
			}
		}, timeoutMs),
		close: async () => {
			if (started !== null) await driver.destroy?.();
		},
	};
};

// STRUCTURAL: Formats arbitrary unrecognized database option values for diagnostics.
const describe = (database: unknown): string => {
	if (database === null) return "null";
	if (database === undefined) return "undefined";
	if (database instanceof Object) {
		const name = database.constructor?.name;
		return name === undefined || name === "Object"
			? `an object with keys [${Object.keys(database).join(", ")}]`
			: `a ${name} instance`;
	}
	return Object.prototype.toString.call(database).slice(8, -1).toLowerCase();
};

// STRUCTURAL: Inspects an arbitrary host database handle (pg Pool, mysql2 pool, Kysely instance, or dialect) at runtime.
export const resolveSqlExecutor = (
	database: unknown,
	timeoutMs: number = STATEMENT_TIMEOUT_MS,
): SqlExecutor => {
	if (database instanceof Function) {
		throw new StudioDatabaseError(
			"no_sql_access",
			"this app passed an adapter factory to the `database` option in `createSenly` (e.g. `drizzleAdapter(db)`), which keeps no driver on `senly.options.database` — Studio has nothing to read tables through. Pass a `pg` Pool or a Kysely dialect instead to use the database explorer.",
		);
	}

	if (isKyselyHolder(database)) {
		return kyselyExecutor(database.db, timeoutMs);
	}
	if (isDialectHolder(database)) {
		return dialectExecutor(database.dialect, timeoutMs);
	}
	if (isDialect(database)) return dialectExecutor(database, timeoutMs);
	if (isPgPool(database)) return poolExecutor(database, timeoutMs);
	if (isCallbackMysqlPool(database)) {
		return mysqlExecutor(database.promise(), timeoutMs);
	}
	if (isMysqlPool(database)) {
		return mysqlExecutor(database, timeoutMs);
	}

	throw new StudioDatabaseError(
		"unsupported_dialect",
		`Studio could not recognize \`senly.options.database\` (${describe(database)}). The database explorer reads a \`pg\` Pool, a \`mysql2\` pool, a Kysely instance (\`{ db }\`), or a Kysely dialect.`,
	);
};
