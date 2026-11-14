import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateTriggers } from "@senly/schema/engine";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, types as pgTypes } from "pg";
import type { QueryResult, QueryResultRow } from "pg";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { senlySchema } from "@/core/db/schema";
import * as schema from "@/core/generated/drizzle/pg/schema";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

import { isDockerAvailable, startTestContainer } from "./docker-container";

const POSTGRES_IMAGE = "postgres:16-alpine";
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

export const integrationUnavailableReason = (): string | null =>
	isDockerAvailable() ? null : "Docker is not available";

export const createTestDatabase = async (): Promise<TestDatabase> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}

	const password = "senly";
	const database = "senly_test";
	const container = startTestContainer({
		prefix: "senly-test-pg",
		image: POSTGRES_IMAGE,
		containerPort: 5432,
		env: { POSTGRES_PASSWORD: password, POSTGRES_DB: database },
	});

	const connectionString = `postgres://postgres:${password}@${container.host}:${container.port}/${database}`;
	const removeContainer = container.remove;

	try {
		await waitForReady(connectionString);

		const pool = new Pool({
			connectionString,
			max: 10,
			types: {
				getTypeParser: ((oid: number, format?: "text" | "binary") =>
					oid === pgTypes.builtins.INT8
						? Number
						: pgTypes.getTypeParser(
								oid,
								format as "text",
							)) as typeof pgTypes.getTypeParser,
			},
		});
		const schemaSql = readFileSync(SCHEMA_SQL_PATH, "utf8");
		await pool.query(schemaSql);
		const guardsSql = generateTriggers({
			dialect: "postgres",
			schema: senlySchema,
		}).sql.join("\n");
		await pool.query(guardsSql);

		const db = drizzle(pool, { schema });
		const adapterFactory = drizzleAdapter(db, {
			provider: "pg",
			schema,
			transaction: true,
		});
		const options = { version: "2026-08-27" } as unknown as SenlyOptions;
		const adapter = adapterFactory(options) as DBAdapter<SenlyOptions>;
		const internalAdapter = createInternalAdapter(adapter, {
			licenseKeySecret: "pg-harness-instance-secret-0123456789abcdef",
		});

		const reset = async () => {
			const { rows: tableRows } = await pool.query<{ tablename: string }>(
				"select tablename from pg_tables where schemaname = 'public'",
			);
			if (tableRows.length === 0) return;
			const { rows: triggerRows } = await pool.query<{
				table_name: string;
				trigger_name: string;
			}>(
				`select c.relname as table_name, t.tgname as trigger_name
				 from pg_trigger t
				 join pg_class c on c.oid = t.tgrelid
				 join pg_namespace n on n.oid = c.relnamespace
				 where n.nspname = 'public' and not t.tgisinternal`,
			);
			const tables = tableRows.map((row) => `"${row.tablename}"`).join(", ");
			const alter = (action: string) =>
				triggerRows
					.map(
						(row) =>
							`alter table "${row.table_name}" ${action} trigger "${row.trigger_name}";`,
					)
					.join("\n");
			await pool.query(
				`${alter("disable")}\ntruncate table ${tables} restart identity cascade;\n${alter("enable always")}`,
			);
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

		const teardown = async () => {
			await Promise.all(
				stockPools.map((created) => created.end().catch(() => {})),
			);
			await pool.end().catch(() => {});
			removeContainer();
		};

		return {
			connectionString,
			pool,
			stockPool,
			adapter,
			internalAdapter,
			reset,
			unguardedQuery,
			teardown,
		};
	} catch (error) {
		removeContainer();
		throw error;
	}
};
