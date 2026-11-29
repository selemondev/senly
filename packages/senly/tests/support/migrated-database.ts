import type {
	Dialect,
	LiveSchema,
	MigrationPlan,
	QueryFn,
	SchemaIR,
} from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { type Connection, createPool } from "mysql2/promise";
import { Pool, types } from "pg";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import {
	createInternalAdapter,
	type InternalAdapterOptions,
} from "@/core/db/adapters/internal-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { SENLY_TABLES_VERSION, senlySchema } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

import { createMySQLHarness, isTestedMysqlImage } from "./mysql-harness";
import { partialFake } from "./partial-fake";
import { provisionPostgresDatabase } from "./pg-harness";

const ENGINES = ["postgres:16", "mysql:8.0", "mysql:8.4", "mysql:9.7"] as const;

export type MigratedEngine = (typeof ENGINES)[number];

export const MIGRATED_ENGINES: readonly MigratedEngine[] = ENGINES.filter(
	(engine) => engine === "postgres:16" || isTestedMysqlImage(engine),
);

export type Refusal = {
	kind: "unique" | "check" | "foreign_key" | "guard" | "other";
	text: string;
};

export interface NumericDecimalPool {
	pool: Pool | MySqlPool;
	close(): Promise<void>;
}

export interface MigratedDatabase {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
	dialect: Dialect;
	pool: Pool | MySqlPool;
	query: QueryFn;
	withConnection<T>(fn: (query: QueryFn) => Promise<T>): Promise<T>;
	plan(): Promise<MigrationPlan>;
	apply(migration: MigrationPlan): Promise<void>;
	insert(table: string, row: Record<string, unknown>): Promise<void>;
	update(
		table: string,
		set: Record<string, unknown>,
		where: Record<string, unknown>,
	): Promise<void>;
	select(
		table: string,
		where: Record<string, unknown>,
	): Promise<Record<string, unknown>[]>;
	lockWaits(): Promise<number>;
	openNumericDecimalPool(): NumericDecimalPool;
	teardown(): Promise<void>;
}

const REFUSAL_KINDS: Record<string, Refusal["kind"]> = {
	"23505": "unique",
	ER_DUP_ENTRY: "unique",
	"23514": "check",
	ER_CHECK_CONSTRAINT_VIOLATED: "check",
	"23503": "foreign_key",
	ER_NO_REFERENCED_ROW_2: "foreign_key",
	ST001: "guard",
};

type DriverError = {
	code?: string;
	sqlState?: string;
	constraint?: string;
	sqlMessage?: string;
	message?: string;
	cause?: unknown;
};

const refusalKind = (record: DriverError): Refusal["kind"] | undefined =>
	REFUSAL_KINDS[record.code ?? ""] ?? REFUSAL_KINDS[record.sqlState ?? ""];

export const classifyRefusal = (error: unknown): Refusal => {
	// SAFETY: pg, mysql2 and Drizzle errors are objects whose fields here are all optional.
	let record = error as DriverError;
	while (
		!refusalKind(record) &&
		record.cause &&
		typeof record.cause === "object"
	) {
		// SAFETY: a driver error's cause is another driver error object.
		record = record.cause as DriverError;
	}
	return {
		kind: refusalKind(record) ?? "other",
		text: record.constraint ?? record.sqlMessage ?? record.message ?? "",
	};
};

export const refusalOf = async (statement: Promise<unknown>) => {
	try {
		await statement;
	} catch (error) {
		return classifyRefusal(error);
	}
	throw new Error("The statement succeeded; a refusal was expected.");
};

export const schemaWithout = (tables: readonly string[]) => {
	const resolved = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
	return buildSchema({
		schemaVersion: SENLY_TABLES_VERSION,
		tables: Object.fromEntries(
			Object.entries(resolved).filter(
				([, table]) => !tables.includes(table.name),
			),
		),
		plugins: [],
	});
};

const fullSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

const internalAdapterOn = async (
	runtime: Parameters<typeof drizzleAdapter>[0],
	internalOptions: InternalAdapterOptions,
) => {
	// SAFETY: the internal methods these tests call read no other option.
	const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
	// SAFETY: drizzleAdapter's factory returns the DBAdapter its options describe.
	const adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
	return {
		adapter,
		internal: createInternalAdapter(adapter, {
			instanceSecret: "migrated-database-instance-secret-0123456789",
			...internalOptions,
		}),
	};
};

const statementsOf = (migration: MigrationPlan) => [
	...migration.session,
	...migration.statements.map((entry) => entry.sql),
];

const migrateWith = (dialect: "postgres" | "mysql", query: QueryFn) => {
	const plan = async () =>
		diffSchema({
			schema: fullSchema,
			live: await introspect({ dialect, query }),
			dialect,
			acceptDataLoss: false,
		});
	const apply = async (migration: MigrationPlan) => {
		for (const sql of statementsOf(migration)) await query(sql);
	};
	return { plan, apply };
};

const introspectEmptyPostgres = async (): Promise<LiveSchema> => {
	const empty = await provisionPostgresDatabase("senly_empty", []);
	const pool = new Pool({ connectionString: empty.connectionString, max: 1 });
	try {
		return await introspect({
			dialect: "postgres",
			query: async (sql, params) => ({
				// SAFETY: QueryFn params are positional values pg accepts as an array.
				rows: (await pool.query(sql, params as unknown[])).rows,
			}),
		});
	} finally {
		await pool.end().catch(() => {});
		await empty.release();
	}
};

let emptyPostgres: Promise<LiveSchema> | undefined;

const startPostgres = async (
	before: SchemaIR,
	internalOptions: InternalAdapterOptions,
): Promise<MigratedDatabase> => {
	emptyPostgres ??= introspectEmptyPostgres();
	const database = await provisionPostgresDatabase(
		"senly_migrated",
		statementsOf(
			diffSchema({
				schema: before,
				live: await emptyPostgres,
				dialect: "postgres",
				acceptDataLoss: false,
			}),
		),
	);
	const { connectionString } = database;
	const pool = new Pool({ connectionString, max: 10 });
	const query: QueryFn = async (sql, params) => ({
		// SAFETY: QueryFn params are positional values pg accepts as an array.
		rows: (await pool.query(sql, params as unknown[])).rows ?? [],
	});
	const { plan, apply } = migrateWith("postgres", query);
	const columns = (row: Record<string, unknown>) =>
		Object.keys(row)
			.map((column) => `"${column}"`)
			.join(", ");
	const conditions = (where: Record<string, unknown>, offset: number) =>
		Object.keys(where)
			.map((column, index) => `"${column}" = $${index + offset + 1}`)
			.join(" and ");
	return {
		...(await internalAdapterOn(
			await createPostgresRuntime(pool, { portableSchema: senlySchema }),
			internalOptions,
		)),
		dialect: "postgres",
		pool,
		query,
		withConnection: async (fn) => {
			const client = await pool.connect();
			try {
				return await fn(async (sql, params) => ({
					// SAFETY: QueryFn params are positional values pg accepts as an array.
					rows: (await client.query(sql, params as unknown[])).rows ?? [],
				}));
			} finally {
				client.release();
			}
		},
		plan: () => plan(),
		apply,
		insert: async (table, row) => {
			await pool.query(
				`insert into "${table}" (${columns(row)}) values (${Object.keys(row)
					.map((_, index) => `$${index + 1}`)
					.join(", ")})`,
				Object.values(row),
			);
		},
		update: async (table, set, where) => {
			await pool.query(
				`update "${table}" set ${Object.keys(set)
					.map((column, index) => `"${column}" = $${index + 1}`)
					.join(", ")} where ${conditions(where, Object.keys(set).length)}`,
				[...Object.values(set), ...Object.values(where)],
			);
		},
		select: async (table, where) =>
			(
				await pool.query(
					`select * from "${table}" where ${conditions(where, 0)}`,
					Object.values(where),
				)
			).rows,
		lockWaits: async () =>
			Number(
				(
					await pool.query(
						"select count(*) as waits from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
					)
				).rows[0]?.waits ?? 0,
			),
		openNumericDecimalPool: () => {
			const stock = types.getTypeParser(types.builtins.NUMERIC, "text");
			types.setTypeParser(types.builtins.NUMERIC, Number);
			const pool = new Pool({ connectionString, max: 2 });
			return {
				pool,
				close: async () => {
					types.setTypeParser(types.builtins.NUMERIC, stock);
					await pool.end().catch(() => undefined);
				},
			};
		},
		teardown: async () => {
			await pool.end().catch(() => {});
			await database.release();
		},
	};
};

const startMySql = async (
	image: string,
	before: SchemaIR,
	internalOptions: InternalAdapterOptions,
): Promise<MigratedDatabase> => {
	const harness = await createMySQLHarness(image);
	const queryOn =
		(target: Connection): QueryFn =>
		async (sql, params) => {
			const [rows] = await target.query(sql, params);
			// SAFETY: a select resolves to row objects; DDL resolves to a result header.
			return {
				rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [],
			};
		};
	const query = queryOn(harness.connection);
	const { plan, apply } = migrateWith("mysql", query);
	const migration = diffSchema({
		schema: before,
		live: await introspect({ dialect: "mysql", query }),
		dialect: "mysql",
		acceptDataLoss: false,
	});
	await harness.seed(statementsOf(migration));
	for (const sql of migration.session) await query(sql);
	const conditions = (where: Record<string, unknown>) =>
		Object.keys(where)
			.map((column) => `\`${column}\` = ?`)
			.join(" and ");
	return {
		...(await internalAdapterOn(
			// SAFETY: mysql2's promise pool has the shape MySqlPool describes.
			await createMySqlRuntime(harness.pool as unknown as MySqlPool, {
				portableSchema: senlySchema,
			}),
			internalOptions,
		)),
		dialect: "mysql",
		// SAFETY: mysql2's promise pool has the shape MySqlPool describes.
		pool: harness.pool as unknown as MySqlPool,
		query,
		withConnection: async (fn) => {
			const connection = await harness.pool.getConnection();
			try {
				return await fn(queryOn(connection));
			} finally {
				connection.release();
			}
		},
		plan: () => plan(),
		apply,
		insert: async (table, row) => {
			await harness.pool.query(`insert into \`${table}\` set ?`, [row]);
		},
		update: async (table, set, where) => {
			await harness.pool.query(
				`update \`${table}\` set ? where ${conditions(where)}`,
				[set, ...Object.values(where)],
			);
		},
		select: async (table, where) => {
			const [rows] = await harness.pool.query(
				`select * from \`${table}\` where ${conditions(where)}`,
				Object.values(where),
			);
			// SAFETY: a select resolves to row objects.
			return rows as Record<string, unknown>[];
		},
		lockWaits: async () => {
			const [rows] = await harness.pool.query(
				"select count(*) as waits from information_schema.processlist where command = 'Query' and info like 'select % for update'",
			);
			// SAFETY: a count select resolves to one row object.
			return Number((rows as { waits: number }[])[0]?.waits ?? 0);
		},
		openNumericDecimalPool: () => {
			const pool: MySqlPool = createPool({
				...harness.connectionOptions,
				connectionLimit: 2,
				decimalNumbers: true,
			});
			return {
				pool,
				close: async () => {
					await Promise.resolve(pool.end()).catch(() => undefined);
				},
			};
		},
		teardown: harness.teardown,
	};
};

export const startMigratedDatabase = async (
	engine: MigratedEngine,
	before: SchemaIR,
	internalOptions: InternalAdapterOptions = {},
): Promise<MigratedDatabase> =>
	engine === "postgres:16"
		? await startPostgres(before, internalOptions)
		: await startMySql(engine, before, internalOptions);
