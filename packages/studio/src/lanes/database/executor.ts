/**
 * Raw-read access to whatever driver the app handed `createSenly`.
 *
 * A booted instance exposes no raw-SQL path: the adapter is model-typed and
 * the payment context keeps no driver handle. The one thing that survives
 * verbatim is `senly.options.database`, so the lane detects that object with
 * the same predicates the SDK's own adapter router uses
 * (packages/senly/src/db/adapters/get-adapter.ts).
 *
 * Every read runs inside `begin read only` with a `statement_timeout`, on one
 * connection: `query` gives one statement its own transaction, and `session`
 * pins the connection so the SQL console can run several inside one. That makes
 * both paths structurally incapable of writing — no flag to forget, no
 * allowlist to keep in sync — and bounds a careless filter to the lane's
 * budget.
 *
 * The kysely shapes are driven structurally (compiled raw queries, the
 * dialect's own driver) rather than through an imported `Kysely`: studio must
 * read the app's driver without pinning the app's kysely release.
 */
import { StudioDatabaseError, toDatabaseError } from "./errors";

export type SqlExecutor = {
	dialect: "postgres";
	/** One statement, in its own read-only transaction. */
	query<T>(text: string, params: readonly unknown[]): Promise<{ rows: T[] }>;
	/**
	 * Pin one connection for the whole callback and open NO transaction: the
	 * caller owns it. This is what the SQL console runs on — several statements
	 * inside one `begin read only`, a backend pid to cancel, and a cursor that
	 * still exists on the next statement. Driver failures that escape the
	 * callback are translated the same way `query`'s are.
	 */
	session<T>(run: (statement: SqlStatement) => Promise<T>): Promise<T>;
	close?(): Promise<void>;
};

/**
 * What a statement on a pinned connection answers, positionally: a row is an
 * array aligned with `fields`, never an object keyed by name, so two output
 * columns that share a name keep both values.
 */
export type SqlStatementResult = {
	/** One array per row, in `fields` order. */
	rows: unknown[][];
	/** Every output column in order, duplicate names included. */
	fields: readonly { name: string }[];
	/**
	 * The command tag's affected-row count for a DML statement, or null when
	 * the driver reports none. Deliberately not `rows.length`: RETURNING
	 * pages can differ from the tag, and a console write reports the tag.
	 */
	affectedCount?: number | null;
};

export type SqlStatement = (
	text: string,
	params: readonly unknown[],
) => Promise<SqlStatementResult>;

/** Per-statement budget. Long enough for a cold count, short enough to fail. */
export const STATEMENT_TIMEOUT_MS = 5000;

type QueryRows = {
	rows?: unknown[];
	/** `pg` reports output columns here; kysely's connection does not. */
	fields?: readonly { name: string }[];
	/** `pg` calls the command tag's count `rowCount`; drivers pass it through. */
	rowCount?: number | null;
};

/**
 * Whether this statement is the first of its own transaction — which is to say
 * whether the connection arrived without one already open.
 *
 * node-postgres does not reset a connection on release, so an app that returns
 * one without committing leaves the next borrower inside its transaction. Two
 * checks that look like they would catch that do not:
 *
 * - Asserting `current_setting('transaction_read_only')` after `begin read
 *   only` passes in exactly the case it is meant to fail. Postgres warns
 *   "there is already a transaction in progress" and then applies the
 *   statement's options to the transaction that IS open, so the setting reads
 *   `on` while the transaction is still the app's. Measured on 16.
 * - An assigned backend xid only exists once that transaction has WRITTEN. An
 *   app that opened one and only read has none, and the read path's `commit`
 *   would still end the app's transaction under it.
 *
 * `transaction_timestamp()` is fixed when a transaction starts and
 *  `statement_timestamp()` when the current statement does; postgres sets them
 * from the same instant for the statement that opens its own transaction, and
 * only for that one. So they are equal exactly when nothing was open before
 * this statement — written or not, `begin`-and-nothing-else included.
 * Reading the WARNING postgres emits for a nested `begin` would be exact too,
 * but `pg` reports it on the client's `notice` event, and only the pool
 * executor below ever holds a client: the kysely and dialect paths would have
 * been left unguarded, and a fence that covers one driver of three is worse
 * than none, because the next reader trusts it.
 *
 * Read BEFORE `begin`, so a connection that fails it is never written to at
 * all — not even the `begin` whose read-only option would otherwise land on
 * the app's own transaction.
 *
 * The residual is a missed detection, never a false refusal: it needs the
 * app's `begin` and this probe to land on the same microsecond across two
 * round trips. Not impossible in principle; not reachable in practice.
 */
export const OWN_TRANSACTION_COLUMN =
	"(transaction_timestamp() = statement_timestamp()) as own";

/**
 * Whether a row of a statement carrying {@link OWN_TRANSACTION_COLUMN} proves
 * this session is the lane's own. An unreadable answer counts as inherited:
 * the boundary is what is being established, and one that cannot be read is
 * not one.
 */
export const isOwnSession = (row: unknown): boolean => {
	if (!(row instanceof Object) || !("own" in row)) return false;
	return row.own === true;
};

/** What every path refuses with when the connection is not the lane's to use. */
export const inheritedTransaction = (): StudioDatabaseError =>
	new StudioDatabaseError(
		"query_failed",
		"this connection arrived inside a transaction the lane did not open: running here would put the read inside the app's transaction, and ending it would commit or discard work that is not the lane's. Nothing was sent.",
	);

/**
 * Runs one statement on an already-acquired connection. `"array"` asks for
 * positional rows, which only `pg` can build; the default is rows keyed by
 * output column name, as every driver answers.
 */
type RunStatement = (
	text: string,
	params: readonly unknown[],
	rowMode?: "array",
) => Promise<QueryRows>;

/** Acquires one connection, runs the callback, always releases. */
type WithConnection = <T>(
	run: (statement: RunStatement) => Promise<T>,
) => Promise<T>;

/** The config form of `pg`'s `query`: the only one that carries `rowMode`. */
type PgQuery = {
	text: string;
	values: readonly unknown[];
	rowMode?: "array";
};

type PgClientLike = {
	query(query: PgQuery): Promise<QueryRows>;
	release(): void;
};
type PgPoolLike = { connect(): Promise<PgClientLike> };

/**
 * Shape-compatible with kysely's `CompiledQuery`. Drivers read `sql` and
 * `parameters`; the raw node and query id ride along so an executor that
 * inspects them behaves exactly as it would for `CompiledQuery.raw`.
 */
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

/**
 * A driver handle mid-detection: every member reads as `unknown`, so a probe
 * has to prove a shape before anything is called.
 */
type DriverCandidate = Record<string, unknown>;

const asCandidate = (value: unknown): DriverCandidate | null =>
	// SAFETY: a non-null object viewed through a string index; every member
	// still reads as `unknown` and is checked before it is used.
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

/**
 * Wrap a connection provider so each statement is its own read-only,
 * time-boxed transaction, with driver failures translated to lane errors.
 */
const readOnly = (
	withConnection: WithConnection,
	timeoutMs: number,
): SqlExecutor["query"] => {
	// `set local` takes a literal, not a bind parameter, so the budget is
	// forced to an integer before it reaches the statement text.
	const budget = Math.max(1, Math.floor(timeoutMs));
	return async <T>(text: string, params: readonly unknown[]) => {
		try {
			return await withConnection(async (statement) => {
				// Before the `begin`, and before the `try` that rolls back,
				// because this path ends in `commit`: on a connection the app
				// leaked an open transaction onto, this read would run inside
				// that transaction and the `commit` would commit the APP's
				// uncommitted work — and the `rollback` in the catch would
				// discard it, which is no more the lane's to do. Refusing here
				// leaves the connection exactly as it was found: the only thing
				// sent to it is this one read.
				const probe = await statement(`select ${OWN_TRANSACTION_COLUMN}`, []);
				if (!isOwnSession(probe.rows?.[0])) throw inheritedTransaction();
				await statement("begin read only", []);
				try {
					// `set local` reverts with the transaction, so the budget
					// never leaks onto a pooled connection the app reuses.
					await statement(`set local statement_timeout = ${budget}`, []);
					const result = await statement(text, params);
					await statement("commit", []);
					// SAFETY: `query<T>` is a caller-declared row shape; the
					// driver returns whatever the statement selected, exactly as
					// `pool.query<T>` does.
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

/**
 * Rows as arrays, however the driver built them. `pg` in array mode already
 * answers that way, with `fields` naming every column. Kysely's connection
 * cannot ask for that mode: it answers rows keyed by name and no `fields`, so
 * the first row's keys are the columns — and two output columns sharing a
 * name have already become one key by the time they arrive here.
 */
const positional = (
	result: QueryRows,
): Pick<SqlStatementResult, "rows" | "fields"> => {
	const rows = result.rows ?? [];
	if (rows.length === 0 || Array.isArray(rows[0])) {
		// SAFETY: array mode builds every row of a result as an array.
		return { rows: rows as unknown[][], fields: result.fields ?? [] };
	}
	// SAFETY: a driver row outside array mode is an object keyed by output
	// column name — the same view `readRows` takes with `query<Record<…>>`.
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

/**
 * Both capabilities over one connection provider. `query` keeps its
 * one-statement-one-transaction contract; `session` hands the pinned connection
 * to the caller and translates whatever escapes.
 */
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
					// A callback that failed may have left its transaction open, or
					// aborted, and this connection goes back to a pool the APP
					// owns: the next checkout would meet "current transaction is
					// aborted". So the session ends the transaction it did not
					// open. The happy path sends nothing, which keeps the app's
					// log free of "there is no transaction in progress"; a failing
					// caller that already rolled back pays that one warning.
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
		try {
			return await run((text, params, rowMode) =>
				client.query(
					rowMode === undefined
						? { text, values: params }
						: { text, values: params, rowMode },
				),
			);
		} finally {
			client.release();
		}
	}, timeoutMs);

const kyselyExecutor = (kysely: KyselyLike, timeoutMs: number): SqlExecutor =>
	executorOver(
		(run) =>
			// `connection()` pins one connection for the callback: without it the
			// transaction and the statement could land on different sessions.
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
		// The driver belongs to the lane, so the lane tears it down. Call this
		// at connector shutdown: a dialect built over a pool the app also uses
		// shares that pool, and kysely's driver ends it on destroy.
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

/**
 * Resolve a read-only SQL executor from `senly.options.database`, or explain
 * why the explorer cannot read this instance. `timeoutMs` is the per-statement
 * budget every read runs under.
 */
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
		// Same order as the SDK's adapter router: kysely shapes first, then the
		// native pools, so studio reads through whatever it actually booted on.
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
