import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { refuseUnservableSchema } from "@/core/context/schema-guard";
import { schemaWithout } from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { MIGRATION_STEPS } from "../../src/migrations/steps";
import { type CliRun, runMain } from "../support/cli";
import {
	LOWERCASE_EMAILS_STEP,
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";

const STEP_ID = LOWERCASE_EMAILS_STEP.id;
const RETIRED_STEP = "2026-11-20-01-payment-attempts-backfill";
const SHIPPED_STEPS = MIGRATION_STEPS.map((step) => step.id);
const CUSTOMER = "01937a00-0000-7000-8000-000000000001";
const BILLING = fileURLToPath(
	new URL("../fixtures/init-steps-app/billing.ts", import.meta.url),
);

describe.skipIf(integrationUnavailableReason() !== null)(
	"init with migration steps on PostgreSQL",
	() => {
		let server: TestDatabase;
		let pool: TestDatabase["pool"];
		let cwd: string;
		let last: CliRun;

		const init = async (): Promise<number> => {
			last = await runMain([
				"init",
				"--cwd",
				cwd,
				"--yes",
				"--no-install",
				"--json",
				"--config",
				BILLING,
			]);
			return last.code;
		};
		const ids = async (sql: string) =>
			(await pool.query(sql)).rows.map((row) => String(row.id));
		const reader = {
			dialect: "postgres" as const,
			rows: async (sql: string) => (await pool.query(sql)).rows,
		};

		beforeAll(async () => {
			server = await createTestDatabase();
			const url = await server.createSiblingDatabase("senly_init_steps");
			// SAFETY: the harness pool is a pg Pool; this package has no direct pg dependency.
			const Pool = server.pool.constructor as new (config: {
				connectionString: string;
				max: number;
			}) => TestDatabase["pool"];
			pool = new Pool({ connectionString: url, max: 5 });
			Object.assign(globalThis, {
				__senlyInitStepsDatabase: {
					schema: schemaWithout([]),
					pool: {
						query: (sql: string, params?: unknown[]) => pool.query(sql, params),
						connect: () => pool.connect(),
						end: async () => {},
					},
				},
			});
			cwd = await mkdtemp(join(tmpdir(), "senly-init-steps-"));
			await writeFile(
				join(cwd, "package.json"),
				`${JSON.stringify({ name: "acme-shop", dependencies: { hono: "4.0.0" } })}\n`,
			);
			await mkdir(join(cwd, "src"));
			await writeFile(
				join(cwd, ".env"),
				"DATABASE_URL=postgres://localhost:5432/app\n",
			);
		}, 300_000);

		afterAll(async () => {
			useShippedMigrationSteps();
			Reflect.deleteProperty(globalThis, "__senlyInitStepsDatabase");
			await pool?.end();
			await server?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("leaves an empty database ready for the app with the shipped steps", async () => {
			useShippedMigrationSteps();
			expect(await init()).toBe(0);
			expect(JSON.parse(last.stdout).migration).toMatchObject({
				ran: true,
				upToDate: false,
			});
			await expect(refuseUnservableSchema(reader)).resolves.toBeUndefined();
		}, 180_000);

		it("serves a database that recorded a retired step once the shipped steps run", async () => {
			useShippedMigrationSteps();
			await pool.query("delete from senly_migrations");
			await pool.query(
				"create table if not exists senly_migrations (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())",
			);
			await pool.query("insert into senly_migrations (id) values ($1)", [
				RETIRED_STEP,
			]);

			expect(await init()).toBe(0);
			expect(
				(await ids("select id from senly_migrations order by id")).sort(),
			).toEqual([RETIRED_STEP, ...SHIPPED_STEPS].sort());
			await expect(refuseUnservableSchema(reader)).resolves.toBeUndefined();
		}, 180_000);

		it("runs a pending step on a database that already has the tables", async () => {
			useMigrationSteps([LOWERCASE_EMAILS_STEP]);
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'Amina@Example.com')",
				[CUSTOMER],
			);
			await pool.query("delete from senly_migrations");

			expect(await init()).toBe(0);
			expect(JSON.parse(last.stdout).migration).toMatchObject({
				upToDate: true,
			});
			expect(await ids("select id from senly_migrations")).toEqual([STEP_ID]);
			expect(await ids("select email as id from customers")).toEqual([
				"amina@example.com",
			]);
		}, 180_000);

		it("records every migration step on an empty database", async () => {
			useMigrationSteps([LOWERCASE_EMAILS_STEP]);
			await pool.query("drop schema public cascade");
			await pool.query("create schema public");

			expect(await init()).toBe(0);
			expect(JSON.parse(last.stdout).migration).toMatchObject({
				ran: true,
				upToDate: false,
			});
			expect(await ids("select id from senly_migrations")).toEqual([STEP_ID]);
		}, 180_000);
	},
);
