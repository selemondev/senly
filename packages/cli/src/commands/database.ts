import type { QueryFn } from "@senly/schema/engine";

import { CliError } from "../core/errors";

export type SqlDialect = "postgres" | "mysql";

/** The billing file's database, reduced to what the CLI needs to read the catalog and run DDL. */
export interface Database {
	dialect: SqlDialect;
	/** Runs one statement on any pooled connection. */
	query: QueryFn;
	/** Runs `fn` with every query on one connection, so session settings and `begin`/`commit` apply to all of them. */
	withConnection<T>(fn: (query: QueryFn) => Promise<T>): Promise<T>;
	/** Ends the pool or driver. */
	close(): Promise<void>;
}

const SUPPORTED =
	"a pg Pool, a mysql2 pool, or Kysely as { db, type } or { dialect, type }";

const isObject = (value: unknown): value is Record<string, unknown> =>
	(typeof value === "object" || typeof value === "function") && value !== null;

const hasMethod = (value: unknown, name: string): boolean =>
	isObject(value) && typeof value[name] === "function";

// SAFETY: every call site checks the method with hasMethod first; the shapes are the drivers' public APIs.
const call = (target: unknown, name: string, ...args: unknown[]): unknown =>
	(target as Record<string, (...rest: unknown[]) => unknown>)[name]?.(...args);

const toRows = (result: unknown): Record<string, unknown>[] =>
	Array.isArray(result)
		? result.filter(isObject).map((row) => ({ ...row }))
		: [];

const unsupported = (source: string, why: string): CliError =>
	new CliError({
		code: "DATABASE_UNSUPPORTED",
		message: "The CLI can't use this database connection",
		why: `${why} The CLI reads ${SUPPORTED}.`,
		fix: `edit ${source} so database is ${SUPPORTED}, e.g. database: new Pool({ connectionString: process.env.DATABASE_URL })`,
	});

const fromPgPool = (pool: unknown): Database => {
	const run =
		(client: unknown): QueryFn =>
		async (sql, params) => {
			const result = await call(client, "query", sql, params ?? []);
			return { rows: toRows(isObject(result) ? result.rows : undefined) };
		};
	return {
		dialect: "postgres",
		query: run(pool),
		withConnection: async (fn) => {
			const client = await call(pool, "connect");
			try {
				return await fn(run(client));
			} finally {
				call(client, "release");
			}
		},
		close: async () => {
			if (hasMethod(pool, "end")) await call(pool, "end");
		},
	};
};

const fromMysqlPool = (pool: unknown): Database => {
	// A callback pool exposes its promise twin through promise(); a mysql2/promise pool already is one.
	const promised = hasMethod(pool, "promise") ? call(pool, "promise") : pool;
	const run =
		(target: unknown): QueryFn =>
		async (sql, params) => {
			const result = await call(target, "query", sql, params ?? []);
			return { rows: toRows(Array.isArray(result) ? result[0] : undefined) };
		};
	return {
		dialect: "mysql",
		query: run(promised),
		withConnection: async (fn) => {
			const connection = await call(promised, "getConnection");
			try {
				return await fn(run(connection));
			} finally {
				call(connection, "release");
			}
		},
		close: async () => {
			if (hasMethod(promised, "end")) await call(promised, "end");
		},
	};
};

// Straight to the driver connection, so Kysely plugins (CamelCasePlugin and friends) don't rewrite catalog rows. The
// object is a raw CompiledQuery; drivers read only `sql` and `parameters`.
const runOnConnection =
	(connection: unknown): QueryFn =>
	async (sql, params) => {
		const result = await call(connection, "executeQuery", {
			sql,
			parameters: params ?? [],
			query: { kind: "RawNode", sqlFragments: [sql], parameters: [] },
			queryId: { queryId: "senly-cli" },
		});
		return { rows: toRows(isObject(result) ? result.rows : undefined) };
	};

interface ConnectionSource {
	provide<T>(fn: (connection: unknown) => Promise<T>): Promise<T>;
	close(): Promise<void>;
}

const fromConnections = (
	dialect: SqlDialect,
	source: ConnectionSource,
): Database => ({
	dialect,
	query: (sql, params) =>
		source.provide((connection) => runOnConnection(connection)(sql, params)),
	withConnection: (fn) =>
		source.provide((connection) => fn(runOnConnection(connection))),
	close: () => source.close(),
});

const fromKysely = (dialect: SqlDialect, db: unknown): Database => {
	const executor = call(db, "getExecutor");
	return fromConnections(dialect, {
		provide: async <T>(fn: (connection: unknown) => Promise<T>) =>
			// SAFETY: provideConnection resolves to whatever the consumer resolves to.
			(await call(executor, "provideConnection", fn)) as T,
		close: async () => {
			await call(db, "destroy");
		},
	});
};

const fromDialect = async (
	dialect: SqlDialect,
	kyselyDialect: unknown,
): Promise<Database> => {
	const driver = call(kyselyDialect, "createDriver");
	await call(driver, "init");
	return fromConnections(dialect, {
		provide: async (fn) => {
			const connection = await call(driver, "acquireConnection");
			try {
				return await fn(connection);
			} finally {
				await call(driver, "releaseConnection", connection);
			}
		},
		close: async () => {
			await call(driver, "destroy");
		},
	});
};

// Kysely names its adapters PostgresAdapter and MysqlAdapter; third-party dialects (Neon, PGlite) reuse them.
const dialectFromKysely = (kyselyDialect: unknown): SqlDialect | null => {
	const adapter = hasMethod(kyselyDialect, "createAdapter")
		? call(kyselyDialect, "createAdapter")
		: undefined;
	for (const value of [adapter, kyselyDialect]) {
		const name = isObject(value) ? (value.constructor?.name ?? "") : "";
		if (/postgres|^pg/i.test(name)) return "postgres";
		if (/mysql/i.test(name)) return "mysql";
	}
	return null;
};

/**
 * Opens `options.database` from the billing file: a pg Pool, a mysql2 pool (callback or promise), or Kysely as
 * `{ db, type }`, `{ dialect, type }` or a bare dialect. `source` names the billing file in error fixes.
 */
export const openDatabase = async (
	database: unknown,
	source = "your billing file",
): Promise<Database> => {
	if (database === undefined || database === null) {
		throw new CliError({
			code: "DATABASE_MISSING",
			message: "No database configured",
			why: `createSenly in ${source} has no database option, so there's nothing to read or change.`,
			fix: `edit ${source} to add database: new Pool({ connectionString: process.env.DATABASE_URL }) to createSenly`,
		});
	}
	if (!isObject(database)) {
		throw unsupported(source, `database is a ${typeof database}.`);
	}

	if ("db" in database || "dialect" in database) {
		const type = database.type;
		if (type !== "postgres" && type !== "mysql") {
			throw unsupported(
				source,
				`Kysely type "${String(type)}" isn't supported; the CLI migrates postgres and mysql.`,
			);
		}
		if (hasMethod(database.db, "getExecutor"))
			return fromKysely(type, database.db);
		if (hasMethod(database.dialect, "createDriver"))
			return fromDialect(type, database.dialect);
		throw unsupported(
			source,
			"database.db isn't a Kysely instance and database.dialect isn't a Kysely dialect.",
		);
	}
	if (hasMethod(database, "createDriver")) {
		const type = dialectFromKysely(database);
		if (type === null) {
			throw unsupported(
				source,
				"The Kysely dialect isn't recognisably PostgreSQL or MySQL.",
			);
		}
		return fromDialect(type, database);
	}
	if (hasMethod(database, "getConnection") && hasMethod(database, "query")) {
		return fromMysqlPool(database);
	}
	if (hasMethod(database, "connect") && hasMethod(database, "query")) {
		return fromPgPool(database);
	}
	throw unsupported(
		source,
		typeof database === "function"
			? "database is an adapter factory, which hides the connection."
			: "database doesn't look like a pg Pool, a mysql2 pool or Kysely.",
	);
};
