/**
 * Disposable PostgreSQL harness for integration tests.
 *
 * Spins up a throwaway Postgres container (Docker), applies the generated
 * schema, and wires the real Senly stack against it — the same
 * `drizzleAdapter` → `createInternalAdapter` path the application uses
 * (`src/lib/payment.ts`). This lets money-path tests exercise true ACID
 * behavior — transaction rollback, unique-constraint races, conditional
 * (compare-and-set) updates — that the in-memory fakes cannot model.
 *
 * The schema fixture (`schema.pg.sql`) is `generateSQL({ dialect: "postgres" })`
 * over `compileSenlySchemaAtVersion("2026-08-27")`, the statements joined by a
 * blank line under the "Generated from" header. Regenerate it that way whenever
 * the schema registry changes.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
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

const POSTGRES_IMAGE = "postgres:16-alpine";
const READY_TIMEOUT_MS = 60_000;
const READY_POLL_MS = 500;

export interface TestDatabase {
	/** libpq connection string for the disposable database. */
	connectionString: string;
	/** Raw pg pool (for direct SQL, e.g. seeding or assertions). */
	pool: Pool;
	/** The Senly query-layer adapter, bound to the real connection. */
	adapter: DBAdapter<SenlyOptions>;
	/** The internal (business-data) adapter under test. */
	internalAdapter: InternalAdapter;
	/** Truncate every table so each test starts from a clean slate. */
	reset: () => Promise<void>;
	/** Stop the container and close the pool. */
	teardown: () => Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = join(here, "schema.pg.sql");

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

const isDockerAvailable = (): boolean => {
	const result = spawnSync("docker", ["info"], { stdio: "ignore" });
	return result.status === 0;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const randomPort = (): number =>
	20_000 + (randomBytes(2).readUInt16BE(0) % 20_000);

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

/**
 * Skip-aware guard: returns the reason a test environment cannot run the harness
 * (no Docker), or `null` when it can. Lets suites `test.skipIf(...)` cleanly in
 * environments without Docker rather than failing.
 */
export const integrationUnavailableReason = (): string | null =>
	isDockerAvailable() ? null : "Docker is not available";

export const createTestDatabase = async (): Promise<TestDatabase> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}

	const containerName = `senly-test-pg-${process.pid}-${randomBytes(4).toString("hex")}`;
	const password = "senly";
	const database = "senly_test";
	const port = randomPort();

	docker([
		"run",
		"-d",
		"--name",
		containerName,
		"-e",
		`POSTGRES_PASSWORD=${password}`,
		"-e",
		`POSTGRES_DB=${database}`,
		"-p",
		`127.0.0.1:${port}:5432`,
		POSTGRES_IMAGE,
	]);

	const connectionString = `postgres://postgres:${password}@127.0.0.1:${port}/${database}`;

	const removeContainer = () => {
		spawnSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
	};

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
