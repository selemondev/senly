// The adapter keeps no raw-SQL path, so the lane reads `senly.options.database` with the SDK adapter router's own checks.
// Every read runs inside `begin read only` with a `statement_timeout`, so neither path can write.
// Kysely is driven structurally so Studio does not pin the app's kysely release.
import { StudioDatabaseError, toDatabaseError } from "./errors";

export type SqlExecutor = {
	dialect: "postgres";
	/** One statement, in its own read-only transaction. */
	query<T>(text: string, params: readonly unknown[]): Promise<{ rows: T[] }>;
	/** Pins one connection for the callback without opening a transaction; the caller owns it. */
	session<T>(run: (statement: SqlStatement) => Promise<T>): Promise<T>;
	close?(): Promise<void>;
};

/** Rows are positional arrays aligned with `fields`, so two output columns that share a name keep both values. */
export type SqlStatementResult = {
	rows: unknown[][];
	/** `dataTypeID` is the column's type oid, which `pg` reports and kysely's connection does not. */
	fields: readonly { name: string; dataTypeID?: number }[];
	/** The command tag's count, or null; not `rows.length`, since RETURNING rows can differ from the tag. */
	affectedCount?: number | null;
};

export type SqlStatement = (
	text: string,
	params: readonly unknown[],
) => Promise<SqlStatementResult>;

/** Long enough for a cold count, short enough that a runaway explorer read fails fast instead of holding the app's connection. */
export const STATEMENT_TIMEOUT_MS = 5000;

type QueryRows = {
	rows?: unknown[];
	/** `pg` reports output columns here; kysely's connection does not. */
	fields?: readonly { name: string; dataTypeID?: number }[];
	/** `pg` calls the command tag's count `rowCount`; drivers pass it through. */
	rowCount?: number | null;
};

/**
 * True when the statement opened its own transaction. node-postgres does not reset a released connection,
 * so an app can leak an open transaction; read this before `begin read only`, which would hide it.
 */
export const OWN_TRANSACTION_COLUMN =
	"(transaction_timestamp() = statement_timestamp()) as own";

/** Proves the session is the lane's own; an unreadable answer counts as inherited. */
export const isOwnSession = (row: unknown): boolean => {
	if (!(row instanceof Object) || !("own" in row)) return false;
	return row.own === true;
};

export const inheritedTransaction = (): StudioDatabaseError =>
	new StudioDatabaseError(
		"query_failed",
		"this connection arrived inside a transaction the lane did not open: running here would put the read inside the app's transaction, and ending it would commit or discard work that is not the lane's. Nothing was sent.",
	);

/** `"array"` asks for positional rows, which only `pg` can build; otherwise rows are keyed by column name. */
type RunStatement = (
	text: string,
	params: readonly unknown[],
	rowMode?: "array",
) => Promise<QueryRows>;

type WithConnection = <T>(
	run: (statement: RunStatement) => Promise<T>,
) => Promise<T>;

type TypeParser = (value: string) => unknown;

type TypeParsers = {
	getTypeParser(oid: number, format?: string): TypeParser;
};

/** The config form of `pg`'s `query`: the only one that carries `rowMode` and per-query `types`. */
type PgQuery = {
	text: string;
	values: readonly unknown[];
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

/**
 * `pg` parses a `date` into local midnight, which then encodes as an instant shifted by the host's time zone,
 * so dates and date arrays are read with the client's own text parsers and arrive as `YYYY-MM-DD`.
 */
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

/** Matches kysely's `CompiledQuery`, raw node included, so an executor that inspects it behaves as with `CompiledQuery.raw`. */
type CompiledQueryLike = {
	sql: string;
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
	sql: string,
	parameters: readonly unknown[],
): CompiledQueryLike => ({
	sql,
	parameters,
	query: { kind: "RawNode", sqlFragments: [sql], parameters: [] },
	queryId: { queryId: "senly-studio" },
});

type DriverCandidate = Record<string, unknown>;

const asCandidate = (value: unknown): DriverCandidate | null =>
	// SAFETY: every member still reads as `unknown` and is checked before use.
	value instanceof Object ? (value as DriverCandidate) : null;

const isPgPool = (database: DriverCandidate): database is PgPoolLike =>
	typeof database.connect === "function";

const isKyselyHolder = (
	database: DriverCandidate,
): database is { db: KyselyLike } => {
	const kysely = asCandidate(database.db);
	return (
		kysely !== null &&
		typeof kysely.executeQuery === "function" &&
		typeof kysely.connection === "function"
	);
};

const isDialectHolder = (
	database: DriverCandidate,
): database is { dialect: DialectLike } =>
	typeof asCandidate(database.dialect)?.createDriver === "function";

const isDialect = (database: DriverCandidate): database is DialectLike =>
	typeof database.createDriver === "function";

const readOnly = (
	withConnection: WithConnection,
	timeoutMs: number,
): SqlExecutor["query"] => {
	// `set local` takes a literal, not a bind parameter, so the budget is forced to an integer.
	const budget = Math.max(1, Math.floor(timeoutMs));
	return async <T>(text: string, params: readonly unknown[]) => {
		try {
			return await withConnection(async (statement) => {
				// Probe before `begin`: on a leaked transaction, this path's `commit` would commit the app's work.
				const probe = await statement(`select ${OWN_TRANSACTION_COLUMN}`, []);
				if (!isOwnSession(probe.rows?.[0])) throw inheritedTransaction();
				await statement("begin read only", []);
				try {
					// `set local` reverts with the transaction, so the budget never leaks onto a pooled connection.
					await statement(`set local statement_timeout = ${budget}`, []);
					const result = await statement(text, params);
					await statement("commit", []);
					// SAFETY: `T` is the caller's declared row shape, as with `pool.query<T>`.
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

/** Kysely cannot request array mode, so its rows arrive keyed by name with duplicate column names already merged. */
const positional = (
	result: QueryRows,
): Pick<SqlStatementResult, "rows" | "fields"> => {
	const rows = result.rows ?? [];
	if (rows.length === 0 || Array.isArray(rows[0])) {
		// SAFETY: array mode builds every row of a result as an array.
		return { rows: rows as unknown[][], fields: result.fields ?? [] };
	}
	// SAFETY: outside array mode, a driver row is an object keyed by output column name.
	const keyed = rows as Record<string, unknown>[];
	const names = Object.keys(keyed[0] ?? {});
	return {
		rows: keyed.map((row) => names.map((name) => row[name])),
		fields: names.map((name) => ({ name })),
	};
};

const asStatement =
	(run: RunStatement): SqlStatement =>
	async (text, params) => {
		const result = await run(text, params, "array");
		return { ...positional(result), affectedCount: result.rowCount ?? null };
	};

const executorOver = (
	withConnection: WithConnection,
	timeoutMs: number,
): SqlExecutor => ({
	dialect: "postgres",
	query: readOnly(withConnection, timeoutMs),
	session: async (run) => {
		try {
			return await withConnection(async (statement) => {
				try {
					return await run(asStatement(statement));
				} catch (error) {
					// A failed callback can leave a transaction open on a pooled connection. Rolling back only on
					// failure keeps "there is no transaction in progress" out of the app's log.
					await statement("rollback", []).catch(() => undefined);
					throw error;
				}
			});
		} catch (error) {
			throw toDatabaseError(error);
		}
	},
});

const poolExecutor = (pool: PgPoolLike, timeoutMs: number): SqlExecutor =>
	executorOver(async (run) => {
		const client = await pool.connect();
		const types = datesAsText(client);
		try {
			return await run((text, params, rowMode) => {
				const query: PgQuery = { text, values: params };
				if (rowMode !== undefined) query.rowMode = rowMode;
				if (types !== undefined) query.types = types;
				return client.query(query);
			});
		} finally {
			client.release();
		}
	}, timeoutMs);

const kyselyExecutor = (kysely: KyselyLike, timeoutMs: number): SqlExecutor =>
	executorOver(
		(run) =>
			// `connection()` pins one connection, so the transaction and the statement share a session.
			kysely
				.connection()
				.execute((connected) =>
					run((text, params) =>
						connected.executeQuery(compileRaw(text, params)),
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
				return await run((text, params) =>
					connection.executeQuery(compileRaw(text, params)),
				);
			} finally {
				await driver.releaseConnection(connection);
			}
		}, timeoutMs),
		// Kysely's driver ends its pool on destroy, and that pool may be shared with the app.
		close: async () => {
			if (started !== null) await driver.destroy?.();
		},
	};
};

const describe = (database: unknown): string => {
	if (database === null) return "null";
	if (database === undefined) return "undefined";
	if (typeof database !== "object") return typeof database;
	const name = database.constructor?.name;
	return name === undefined || name === "Object"
		? `an object with keys [${Object.keys(database).join(", ")}]`
		: `a ${name} instance`;
};

/** Throws a `StudioDatabaseError` explaining why when `database` holds no readable Postgres driver. */
export const resolveSqlExecutor = (
	database: unknown,
	timeoutMs: number = STATEMENT_TIMEOUT_MS,
): SqlExecutor => {
	if (typeof database === "function") {
		throw new StudioDatabaseError(
			"no_sql_access",
			"this app passed an adapter factory to `createSenly({ database })` (e.g. `drizzleAdapter(db)`), which keeps no driver on `senly.options.database` — Studio has nothing to read tables through. Pass a `pg` Pool or a Kysely dialect instead to use the database explorer.",
		);
	}

	const candidate = asCandidate(database);
	if (candidate !== null) {
		// Same order as the SDK's adapter router, so Studio reads through whatever the app booted on.
		if (isKyselyHolder(candidate))
			return kyselyExecutor(candidate.db, timeoutMs);
		if (isDialectHolder(candidate)) {
			return dialectExecutor(candidate.dialect, timeoutMs);
		}
		if (isDialect(candidate)) return dialectExecutor(candidate, timeoutMs);
		if (isPgPool(candidate)) return poolExecutor(candidate, timeoutMs);
		if (typeof candidate.getConnection === "function") {
			throw new StudioDatabaseError(
				"unsupported_dialect",
				"`senly.options.database` is a mysql2 pool; the database explorer reads postgres only. Everything else in Studio still works.",
			);
		}
	}

	throw new StudioDatabaseError(
		"unsupported_dialect",
		`Studio could not recognize \`senly.options.database\` (${describe(database)}). The database explorer reads a \`pg\` Pool, a Kysely instance (\`{ db }\`), or a Kysely dialect.`,
	);
};
