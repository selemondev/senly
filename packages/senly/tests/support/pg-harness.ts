import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateTriggers } from "@senly/schema/engine";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, types as pgTypes } from "pg";
import type { QueryResult, QueryResultRow } from "pg";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import {
	createInternalAdapter,
	type InternalAdapterOptions,
} from "@/core/db/adapters/internal-adapter";
import { SENLY_SCHEMA_VERSION, senlySchema } from "@/core/db/schema";
import * as schema from "@/core/generated/drizzle/pg/schema";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { type ApiVersion, DEFAULT_VERSION } from "@/core/utils/version";

import { databasePaymentRegistry } from "./database-payment-registry";
import { ensureSharedServer, isDockerAvailable } from "./docker-container";
import { partialFake } from "./partial-fake";

const POSTGRES_IMAGE = "postgres:16-alpine";
const SHARED_SERVER_ENV = "SENLY_TEST_POSTGRES_URL";
const READY_TIMEOUT_MS = 60_000;
const READY_POLL_MS = 500;

export interface TestDatabase {
	connectionString: string;
	pool: Pool;
	stockPool: () => Pool;
	adapter: DBAdapter<SenlyOptions>;
	internalAdapter: InternalAdapter;
	reset: () => Promise<void>;
	unguardedQuery: <Row extends QueryResultRow = QueryResultRow>(
		tables: readonly string[],
		sql: string,
		params?: readonly unknown[],
	) => Promise<QueryResult<Row>>;
	createSiblingDatabase: (name: string) => Promise<string>;
	teardown: () => Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = join(here, "schema.pg.sql");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForReady = async (connectionString: string): Promise<void> => {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastError: unknown;
	while (Date.now() < deadline) {
		const probe = new Pool({
			connectionString,
			connectionTimeoutMillis: 1_000,
		});
		try {
			await probe.query("select 1");
			await probe.end();
			return;
		} catch (error) {
			lastError = error;
			await probe.end().catch(() => {});
			await sleep(READY_POLL_MS);
		}
	}
	throw new Error(
		`Postgres container did not become ready in ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
	);
};

interface ProvisionedDatabase {
	connectionString: string;
	release: () => Promise<void>;
}

const schemaStatements = (): string[] => [
	readFileSync(SCHEMA_SQL_PATH, "utf8"),
	generateTriggers({ dialect: "postgres", schema: senlySchema }).sql.join("\n"),
	"create table senly_migrations (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())",
	...(SENLY_SCHEMA_VERSION === null
		? []
		: [`insert into senly_migrations (id) values ('${SENLY_SCHEMA_VERSION}')`]),
];

const applySchema = async (
	connectionString: string,
	statements: readonly string[],
): Promise<void> => {
	const pool = new Pool({ connectionString, max: 1 });
	try {
		for (const statement of statements) await pool.query(statement);
	} finally {
		await pool.end();
	}
};

const databaseUrl = (serverUrl: string, database: string): string => {
	const url = new URL(serverUrl);
	url.pathname = `/${database}`;
	return url.toString();
};

const localSharedServerUrl = (): string => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}
	const { host, port } = ensureSharedServer({
		image: POSTGRES_IMAGE,
		containerPort: 5432,
		dataDir: "/var/lib/postgresql/data",
		env: { POSTGRES_PASSWORD: "senly" },
		command: [
			"-c",
			"fsync=off",
			"-c",
			"synchronous_commit=off",
			"-c",
			"full_page_writes=off",
			"-c",
			"max_connections=1000",
		],
	});
	return `postgres://postgres:senly@${host}:${port}/postgres`;
};

const ensureTemplate = async (
	admin: Pool,
	serverUrl: string,
	statements: readonly string[],
): Promise<string> => {
	const digest = createHash("sha256")
		.update(statements.join("\n"))
		.digest("hex")
		.slice(0, 16);
	const template = `senly_template_${digest}`;
	const client = await admin.connect();
	try {
		await client.query("select pg_advisory_lock(hashtext($1))", [template]);
		const existing = await client.query(
			"select 1 from pg_database where datname = $1",
			[template],
		);
		if (existing.rowCount === 0) {
			const building = `${template}_${randomBytes(4).toString("hex")}`;
			await client.query(`create database "${building}"`);
			try {
				await applySchema(databaseUrl(serverUrl, building), statements);
				await client.query(
					`alter database "${building}" rename to "${template}"`,
				);
			} catch (error) {
				await client
					.query(`drop database if exists "${building}" with (force)`)
					.catch(() => {});
				throw error;
			}
		}
	} finally {
		await client
			.query("select pg_advisory_unlock(hashtext($1))", [template])
			.catch(() => {});
		client.release();
	}
	return template;
};

const isAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
};

let orphansDropped = false;

const dropDatabasesOfDeadProcesses = async (admin: Pool): Promise<void> => {
	if (orphansDropped) return;
	orphansDropped = true;
	const { rows } = await admin.query<{ datname: string; pid: string }>(
		"select datname, substring(datname from '_(\\d+)_[0-9a-f]{8}$') as pid from pg_database where datname ~ '_\\d+_[0-9a-f]{8}$'",
	);
	for (const { datname, pid } of rows) {
		if (isAlive(Number(pid))) continue;
		await admin
			.query(`drop database if exists "${datname}" with (force)`)
			.catch(() => {});
	}
};

export const provisionPostgresDatabase = async (
	prefix: string,
	statements: readonly string[],
): Promise<ProvisionedDatabase> => {
	const serverUrl = process.env[SHARED_SERVER_ENV] ?? localSharedServerUrl();
	await waitForReady(serverUrl);
	const admin = new Pool({ connectionString: serverUrl, max: 2 });
	try {
		await dropDatabasesOfDeadProcesses(admin);
		const template = await ensureTemplate(admin, serverUrl, statements);
		const database = `${prefix}_${process.pid}_${randomBytes(4).toString("hex")}`;
		await admin.query(`create database "${database}" template "${template}"`);
		return {
			connectionString: databaseUrl(serverUrl, database),
			release: async () => {
				await admin
					.query(`drop database if exists "${database}"`)
					.catch(() => {});
				await admin.end().catch(() => {});
			},
		};
	} catch (error) {
		await admin.end().catch(() => {});
		throw error;
	}
};

export const integrationUnavailableReason = (): string | null =>
	process.env[SHARED_SERVER_ENV] || isDockerAvailable()
		? null
		: "Docker is not available";

interface ReplicaTrigger {
	name: string;
	restore: string;
}

interface ResetCatalog {
	filledTables: string;
	restartSequences: string;
	replicaTriggers: Map<string, ReplicaTrigger[]>;
}

const loadResetCatalog = async (pool: Pool): Promise<ResetCatalog> => {
	const [tables, triggers, sequences] = await Promise.all([
		pool.query<{ name: string }>(
			"select tablename as name from pg_tables where schemaname = 'public' and tablename not in ('senly_migrations', 'senly_tables', 'currencies')",
		),
		pool.query<ReplicaTrigger & { table_name: string }>(
			`select c.relname as table_name, t.tgname as name,
			   case t.tgenabled when 'A' then 'enable always' else 'enable replica' end as restore
			 from pg_trigger t
			 join pg_class c on c.oid = t.tgrelid
			 join pg_namespace n on n.oid = c.relnamespace
			 where n.nspname = 'public' and not t.tgisinternal and t.tgenabled in ('A', 'R')`,
		),
		pool.query<{ name: string; table_name: string }>(
			`select s.relname as name, t.relname as table_name
			 from pg_class s
			 join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
			 join pg_class t on t.oid = d.refobjid
			 join pg_namespace n on n.oid = s.relnamespace
			 where s.relkind = 'S' and n.nspname = 'public'`,
		),
	]);
	const names = new Set(tables.rows.map((row) => row.name));
	const replicaTriggers = new Map<string, ReplicaTrigger[]>();
	for (const { table_name, name, restore } of triggers.rows) {
		replicaTriggers.set(table_name, [
			...(replicaTriggers.get(table_name) ?? []),
			{ name, restore },
		]);
	}
	const owned = sequences.rows
		.filter((row) => names.has(row.table_name))
		.map((row) => `'${row.name}'`);
	return {
		filledTables: [...names]
			.map(
				(name) =>
					`select '${name}' as name where exists (select from "${name}")`,
			)
			.join(" union all "),
		restartSequences:
			owned.length === 0
				? ""
				: `select setval(format('%I', sequencename)::regclass, start_value, false) from pg_sequences where schemaname = 'public' and last_value is not null and sequencename in (${owned.join(", ")})`,
		replicaTriggers,
	};
};

export const createTestDatabase = async (
	version: ApiVersion = DEFAULT_VERSION,
	paymentRegistry: InternalAdapterOptions["paymentRegistry"] = databasePaymentRegistry(),
): Promise<TestDatabase> => {
	const { connectionString, release } = await provisionPostgresDatabase(
		"senly_test",
		schemaStatements(),
	);

	try {
		// SAFETY: INT8 overrides only the text parser for bigint columns; all other OIDs delegate to pg-types.
		const getTypeParser = ((oid: number, format?: "text" | "binary") => {
			if (oid === pgTypes.builtins.INT8) return Number;
			return format === "binary"
				? pgTypes.getTypeParser(oid, "binary")
				: pgTypes.getTypeParser(oid, format);
		}) as typeof pgTypes.getTypeParser;
		const pool = new Pool({
			connectionString,
			max: 10,
			types: { getTypeParser },
		});
		const db = drizzle(pool, { schema });
		const adapterFactory = drizzleAdapter(db, {
			provider: "pg",
			schema,
			transaction: true,
		});
		const options = partialFake<SenlyOptions>({ version });
		// SAFETY: drizzleAdapter's factory returns the DBAdapter its options describe.
		const adapter = adapterFactory(options) as DBAdapter<SenlyOptions>;
		const internalAdapter = createInternalAdapter(adapter, {
			apiVersion: version,
			paymentRegistry,
			instanceSecret: "pg-harness-instance-secret-0123456789abcdef",
		});

		let catalog: Promise<ResetCatalog> | undefined;
		const reset = async () => {
			catalog ??= loadResetCatalog(pool);
			const { filledTables, restartSequences, replicaTriggers } = await catalog;
			if (restartSequences) await pool.query(restartSequences);
			if (!filledTables) return;
			const { rows } = await pool.query<{ name: string }>(filledTables);
			if (rows.length === 0) return;
			const guarded = rows.flatMap(({ name: table }) =>
				(replicaTriggers.get(table) ?? []).map((trigger) => ({
					table,
					...trigger,
				})),
			);
			const client = await pool.connect();
			try {
				await client.query("begin");
				await client.query(
					[
						"set local session_replication_role = replica;",
						...guarded.map(
							({ table, name }) =>
								`alter table "${table}" disable trigger "${name}";`,
						),
						...rows.map(({ name }) => `delete from "${name}";`),
						...guarded.map(
							({ table, name, restore }) =>
								`alter table "${table}" ${restore} trigger "${name}";`,
						),
					].join("\n"),
				);
				await client.query("commit");
			} catch (error) {
				await client.query("rollback").catch(() => {});
				throw error;
			} finally {
				client.release();
			}
		};

		const unguardedQuery: TestDatabase["unguardedQuery"] = async (
			tables,
			sql,
			params,
		) => {
			const client = await pool.connect();
			try {
				await client.query("begin");
				const { rows } = await client.query<{
					table_name: string;
					trigger_name: string;
				}>(
					`select c.relname as table_name, t.tgname as trigger_name
					 from pg_trigger t
					 join pg_class c on c.oid = t.tgrelid
					 join pg_namespace n on n.oid = c.relnamespace
					 where n.nspname = 'public' and not t.tgisinternal and c.relname = any($1)`,
					[[...tables]],
				);
				const alter = (action: string) =>
					rows
						.map(
							(row) =>
								`alter table "${row.table_name}" ${action} trigger "${row.trigger_name}";`,
						)
						.join("\n");
				if (rows.length > 0) await client.query(alter("disable"));
				const result = await client.query(
					sql,
					params ? [...params] : undefined,
				);
				if (rows.length > 0) await client.query(alter("enable always"));
				await client.query("commit");
				return result;
			} catch (error) {
				await client.query("rollback").catch(() => {});
				throw error;
			} finally {
				client.release();
			}
		};

		const stockPools: Pool[] = [];
		const stockPool = () => {
			const created = new Pool({ connectionString, max: 10 });
			stockPools.push(created);
			return created;
		};

		const siblings: string[] = [];
		const createSiblingDatabase = async (name: string) => {
			const database = `${name}_${process.pid}_${randomBytes(4).toString("hex")}`;
			await pool.query(`create database "${database}"`);
			siblings.push(database);
			return databaseUrl(connectionString, database);
		};

		const teardown = async () => {
			await Promise.all(
				stockPools.map((created) => created.end().catch(() => {})),
			);
			for (const database of siblings) {
				await pool
					.query(`drop database if exists "${database}"`)
					.catch(() => {});
			}
			await pool.end().catch(() => {});
			await release();
		};

		return {
			connectionString,
			pool,
			stockPool,
			adapter,
			internalAdapter,
			reset,
			unguardedQuery,
			createSiblingDatabase,
			teardown,
		};
	} catch (error) {
		await release();
		throw error;
	}
};
