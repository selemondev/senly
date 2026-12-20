import type { QueryFn } from "@senly/schema/engine";

import { CliError } from "../core/errors";

export type SqlDialect = "postgres" | "mysql";

export interface Database {
	dialect: SqlDialect;
	query: QueryFn;
	withConnection<T>(fn: (query: QueryFn) => Promise<T>): Promise<T>;
	close(): Promise<void>;
}

type QueryParams = Parameters<QueryFn>[1];
type QueryRows = Awaited<ReturnType<QueryFn>>["rows"];
type QueryRow = QueryRows[number];

interface PgQueryResult {
	rows?: QueryRows;
}

interface PgQueryable {
	query(sql: string, params: NonNullable<QueryParams>): Promise<PgQueryResult>;
}

interface PgClient extends PgQueryable {
	release?: () => void;
}

interface PgPool extends PgQueryable {
	connect(): Promise<PgClient>;
	end?: () => Promise<void>;
}

interface MysqlResultHeader {
	affectedRows?: number;
}

type MysqlQueryResult = readonly (QueryRows | MysqlResultHeader | undefined)[];

interface MysqlQueryable {
	query(
		sql: string,
		params: NonNullable<QueryParams>,
	): Promise<MysqlQueryResult>;
}

interface MysqlConnection extends MysqlQueryable {
	release?: () => void;
}

interface MysqlPromisedPool extends MysqlQueryable {
	getConnection(): Promise<MysqlConnection>;
	end?: () => Promise<void>;
}

interface MysqlPool extends MysqlPromisedPool {
	promise?: () => MysqlPromisedPool;
}

interface KyselyCompiledQuery {
	sql: string;
	parameters: NonNullable<QueryParams>;
	query: { kind: "RawNode"; sqlFragments: string[]; parameters: never[] };
	queryId: { queryId: string };
}

interface KyselyConnection {
	executeQuery(query: KyselyCompiledQuery): Promise<PgQueryResult>;
}

interface KyselyExecutor {
	provideConnection<T>(
		fn: (connection: KyselyConnection) => Promise<T>,
	): Promise<T>;
}

interface KyselyDb {
	getExecutor(): KyselyExecutor;
	destroy?: () => Promise<void>;
}

interface KyselyDriver {
	init?: () => Promise<void>;
	acquireConnection(): Promise<KyselyConnection>;
	releaseConnection?: (connection: KyselyConnection) => Promise<void>;
	destroy?: () => Promise<void>;
}

interface KyselyAdapter {
	readonly constructor?: { readonly name?: string };
}

interface KyselyDialect {
	createDriver(): KyselyDriver;
	createAdapter?: () => KyselyAdapter;
}

interface DriverCandidate {
	db?: DriverCandidate;
	dialect?: DriverCandidate;
	type?: SqlDialect | string;
	getExecutor?: () => KyselyExecutor;
	createDriver?: () => KyselyDriver;
	createAdapter?: () => KyselyAdapter;
	getConnection?: () => Promise<MysqlConnection>;
	connect?: () => Promise<PgClient>;
	query?: PgQueryable["query"] | MysqlQueryable["query"];
	promise?: () => MysqlPromisedPool;
	end?: () => Promise<void>;
}

const SUPPORTED =
	"a pg Pool, a mysql2 pool, or Kysely as { db, type } or { dialect, type }";

const isRow = (value: unknown): value is QueryRow =>
	value instanceof Object && !(value instanceof Function);

const toRows = (
	result: QueryRows | MysqlResultHeader | undefined,
): QueryRows =>
	Array.isArray(result) ? result.filter(isRow).map((row) => ({ ...row })) : [];

const EXAMPLE =
	"database: new Pool({ connectionString: process.env.DATABASE_URL })";

export const mysqlAuthFix = (error: Error | undefined): string | undefined =>
	error && "code" in error && error.code === "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED"
		? "Configure MySQL TLS or pin the trusted server public key in mysql2's serverPublicKey option. New Senly apps read MYSQL_SERVER_PUBLIC_KEY."
		: undefined;

const unsupported = (source: string, why: string): CliError =>
	new CliError({
		reason: "database_unsupported",
		message: "Can't use this database connection.",
		why: `${why} The CLI reads ${SUPPORTED}.`,
		rows: [["Example", EXAMPLE]],
		fix: { text: `Edit ${source} so database is ${SUPPORTED}.` },
		data: { source },
	});

const fromPgPool = (pool: PgPool): Database => {
	const run =
		(client: PgQueryable): QueryFn =>
		async (sql, params) => {
			const result = await client.query(sql, params ?? []);
			return {
				rows: toRows(result instanceof Object ? result.rows : undefined),
			};
		};
	return {
		dialect: "postgres",
		query: run(pool),
		withConnection: async (fn) => {
			const client = await pool.connect();
			try {
				return await fn(run(client));
			} finally {
				client.release?.();
			}
		},
		close: async () => {
			if (pool.end instanceof Function) await pool.end();
		},
	};
};

const fromMysqlPool = (pool: MysqlPool): Database => {
	const promised = pool.promise instanceof Function ? pool.promise() : pool;
	const run =
		(target: MysqlQueryable): QueryFn =>
		async (sql, params) => {
			const result = await target.query(sql, params ?? []);
			return { rows: toRows(Array.isArray(result) ? result[0] : undefined) };
		};
	return {
		dialect: "mysql",
		query: run(promised),
		withConnection: async (fn) => {
			const connection = await promised.getConnection();
			try {
				return await fn(run(connection));
			} finally {
				connection.release?.();
			}
		},
		close: async () => {
			if (promised.end instanceof Function) await promised.end();
		},
	};
};

const runOnConnection =
	(connection: KyselyConnection): QueryFn =>
	async (sql, params) => {
		const result = await connection.executeQuery({
			sql,
			parameters: params ?? [],
			query: { kind: "RawNode", sqlFragments: [sql], parameters: [] },
			queryId: { queryId: "senly-cli" },
		});
		return {
			rows: toRows(result instanceof Object ? result.rows : undefined),
		};
	};

interface ConnectionSource {
	provide<T>(fn: (connection: KyselyConnection) => Promise<T>): Promise<T>;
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

const fromKysely = (dialect: SqlDialect, db: KyselyDb): Database => {
	const executor = db.getExecutor();
	return fromConnections(dialect, {
		provide: (fn) => executor.provideConnection(fn),
		close: async () => {
			await db.destroy?.();
		},
	});
};

const fromDialect = async (
	dialect: SqlDialect,
	kyselyDialect: KyselyDialect,
): Promise<Database> => {
	const driver = kyselyDialect.createDriver();
	await driver.init?.();
	return fromConnections(dialect, {
		provide: async (fn) => {
			const connection = await driver.acquireConnection();
			try {
				return await fn(connection);
			} finally {
				await driver.releaseConnection?.(connection);
			}
		},
		close: async () => {
			await driver.destroy?.();
		},
	});
};

const dialectFromKysely = (kyselyDialect: KyselyDialect): SqlDialect | null => {
	const adapter =
		kyselyDialect.createAdapter instanceof Function
			? kyselyDialect.createAdapter()
			: undefined;
	for (const value of [adapter, kyselyDialect]) {
		const name = value instanceof Object ? (value.constructor?.name ?? "") : "";
		if (/postgres|^pg/i.test(name)) return "postgres";
		if (/mysql/i.test(name)) return "mysql";
	}
	return null;
};

// STRUCTURAL: accepts any user-configured database handle (pg Pool, mysql2 pool, Kysely db/dialect) from createSenly().
export const openDatabase = async (
	database: unknown,
	source = "the billing file",
): Promise<Database> => {
	if (database === undefined || database === null) {
		throw new CliError({
			reason: "database_missing",
			message: "Can't read the database. None is configured.",
			why: `createSenly in ${source} has no database option.`,
			rows: [["Example", EXAMPLE]],
			fix: { text: `Add the database option to createSenly in ${source}.` },
			data: { source },
		});
	}
	if (!(database instanceof Object)) {
		const kind = Object.prototype.toString
			.call(database)
			.slice(8, -1)
			.toLowerCase();
		throw unsupported(source, `database is a ${kind}.`);
	}

	// SAFETY: verified non-null object/function above; every driver method is verified with instanceof Function before use.
	const candidate = database as DriverCandidate;

	if ("db" in database || "dialect" in database) {
		const { type } = candidate;
		if (type !== "postgres" && type !== "mysql") {
			throw unsupported(
				source,
				`Kysely type "${String(type)}" isn't supported; the CLI migrates postgres and mysql.`,
			);
		}
		if (
			candidate.db instanceof Object &&
			candidate.db.getExecutor instanceof Function
		) {
			// SAFETY: verified getExecutor method on the Kysely db instance above.
			return fromKysely(type, candidate.db as KyselyDb);
		}
		if (
			candidate.dialect instanceof Object &&
			candidate.dialect.createDriver instanceof Function
		) {
			// SAFETY: verified createDriver method on the Kysely dialect above.
			return fromDialect(type, candidate.dialect as KyselyDialect);
		}
		throw unsupported(
			source,
			"database.db isn't a Kysely instance and database.dialect isn't a Kysely dialect.",
		);
	}
	if (candidate.createDriver instanceof Function) {
		// SAFETY: verified createDriver method on the Kysely dialect above.
		const dialect = candidate as KyselyDialect;
		const type = dialectFromKysely(dialect);
		if (type === null) {
			throw unsupported(
				source,
				"The Kysely dialect isn't recognisably PostgreSQL or MySQL.",
			);
		}
		return fromDialect(type, dialect);
	}
	if (
		candidate.getConnection instanceof Function &&
		candidate.query instanceof Function
	) {
		// SAFETY: verified getConnection and query methods on the mysql2 pool above.
		return fromMysqlPool(candidate as MysqlPool);
	}
	if (
		candidate.connect instanceof Function &&
		candidate.query instanceof Function
	) {
		// SAFETY: verified connect and query methods on the pg Pool above.
		return fromPgPool(candidate as PgPool);
	}
	throw unsupported(
		source,
		database instanceof Function
			? "database is an adapter factory, which hides the connection."
			: "database doesn't look like a pg Pool, a mysql2 pool or Kysely.",
	);
};
