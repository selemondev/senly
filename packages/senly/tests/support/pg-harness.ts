/**
 * Disposable PostgreSQL harness: applies the generated schema and wires the real
 * `drizzleAdapter` → `createInternalAdapter` stack, so money-path tests exercise
 * true ACID behavior the in-memory fakes cannot model.
 *
 * Regenerate `schema.pg.sql` with `generateSQL({ dialect: "postgres" })` over
 * `compileSenlySchemaAtVersion("2026-08-27")` whenever the schema registry changes.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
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
	adapter: DBAdapter<SenlyOptions>;
	internalAdapter: InternalAdapter;
	reset: () => Promise<void>;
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

		const pool = new Pool({ connectionString, max: 10 });
		const schemaSql = readFileSync(SCHEMA_SQL_PATH, "utf8");
		await pool.query(schemaSql);

		const db = drizzle(pool, { schema });
		// `drizzleAdapter(...)` returns an adapter *factory* `(options) => DBAdapter`
		// (the same shape `getBaseAdapter` invokes); the drizzle query path reads
		// almost nothing from `SenlyOptions`, so a minimal options object suffices.
		const adapterFactory = drizzleAdapter(db, {
			provider: "pg",
			schema,
			transaction: true,
		});
		const options = { version: "2026-08-27" } as unknown as SenlyOptions;
		const adapter = adapterFactory(options) as DBAdapter<SenlyOptions>;
		const internalAdapter = createInternalAdapter(adapter);

		const reset = async () => {
			const { rows } = await pool.query<{ tablename: string }>(
				"select tablename from pg_tables where schemaname = 'public'",
			);
			if (rows.length === 0) return;
			const tables = rows.map((row) => `"${row.tablename}"`).join(", ");
			await pool.query(`truncate table ${tables} restart identity cascade`);
		};

		const teardown = async () => {
			await pool.end().catch(() => {});
			removeContainer();
		};

		return {
			connectionString,
			pool,
			adapter,
			internalAdapter,
			reset,
			teardown,
		};
	} catch (error) {
		removeContainer();
		throw error;
	}
};
