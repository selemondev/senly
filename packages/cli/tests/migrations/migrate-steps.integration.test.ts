import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { schemaWithout } from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";

useNpxRunner();

const STEP_ID = "2026-11-20-01-payment-attempts-backfill";
const CUSTOMER = "01937a00-0000-7000-8000-000000000001";
const INTENT = "01937a00-0000-7000-8000-000000000101";
const DATABASE_KEY = "__senlyMigrateStepsDatabase";

const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { $schema: database.schema, options: { database: database.pool } };
`;

describe.skipIf(integrationUnavailableReason() !== null)(
	"migrate with migration steps on PostgreSQL",
	() => {
		let server: TestDatabase;
		let pool: TestDatabase["pool"];
		let cwd: string;
		let last: CliRun;

		const run = async (
			args: string[],
			account: string | undefined,
		): Promise<number> => {
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", account);
			try {
				last = await runMain([...args, "--cwd", cwd, "--config", "billing.ts"]);
			} finally {
				vi.unstubAllEnvs();
			}
			return last.code;
		};
		const document = () => JSON.parse(last.stdout);
		const failure = () =>
			JSON.parse(last.stderr.trim().split("\n").at(-1) ?? "");
		const ids = async (sql: string) =>
			(await pool.query(sql)).rows.map((row) => String(row.id));

		beforeAll(async () => {
			server = await createTestDatabase();
			await server.pool.query("create database senly_steps");
			// SAFETY: the harness pool is a pg Pool; this package has no direct pg dependency.
			const Pool = server.pool.constructor as new (config: {
				connectionString: string;
				max: number;
			}) => TestDatabase["pool"];
			pool = new Pool({
				connectionString: server.connectionString.replace(
					/\/senly_test$/,
					"/senly_steps",
				),
				max: 5,
			});
			const shared = {
				query: (sql: string, params?: unknown[]) => pool.query(sql, params),
				connect: () => pool.connect(),
				end: async () => {},
			};
			Object.assign(globalThis, {
				[DATABASE_KEY]: { schema: schemaWithout([]), pool: shared },
			});
			cwd = await mkdtemp(join(tmpdir(), "senly-migrate-steps-"));
			await writeFile(join(cwd, "billing.ts"), BILLING);
		}, 300_000);

		afterAll(async () => {
			Reflect.deleteProperty(globalThis, DATABASE_KEY);
			await pool?.end();
			await server?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("generate warns that the SQL file leaves out the pending step", async () => {
			expect(await run(["generate", "--yes", "--json"], undefined)).toBe(0);
			expect(document().migration.steps).toEqual([STEP_ID]);
			expect(document().warnings).toContainEqual({
				reason: "migration_step_pending",
				message: `Migration step ${STEP_ID} isn't in the SQL file. It runs only through npx @senly/cli migrate.`,
			});
			expect(
				(
					await pool.query(
						"select table_name from information_schema.tables where table_schema = 'public'",
					)
				).rows,
			).toEqual([]);
		}, 120_000);

		it("refuses with mpesa_account_missing and changes nothing", async () => {
			expect(await run(["migrate", "--yes", "--json"], undefined)).toBe(0);
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'amina@example.com')",
				[CUSTOMER],
			);
			await pool.query(
				`insert into payment_intents (id, customer_id, amount, phone_number, payment_provider, status, provider_metadata) values ($1, $2, 150000, '254708374149', 'DARAJA', 'PROCESSING', '{"initiation_attempt":"att-1"}')`,
				[INTENT, CUSTOMER],
			);
			await pool.query("delete from senly_migrations");
			await pool.query(
				"insert into senly_migration_state (id, migrating_since, target) values (1, '2026-11-20 08:00:00+00', 'left-by-a-failed-run')",
			);

			expect(await run(["migrate", "--yes", "--json"], undefined)).not.toBe(0);
			expect(failure().reason).toBe("mpesa_account_missing");
			expect(await ids("select id from senly_migrations")).toEqual([]);
			expect(await ids("select id from payment_attempts")).toEqual([]);
			expect(
				await ids(
					"select to_char(migrating_since at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as id from senly_migration_state",
				),
			).toEqual(["2026-11-20 08:00:00"]);
		}, 120_000);

		it("lists pending steps on --dry-run and changes nothing", async () => {
			expect(await run(["migrate", "--dry-run", "--json"], "174379")).toBe(0);
			expect(document().outcome).toBe("planned");
			expect(document().migration).toMatchObject({
				upToDate: true,
				dryRun: true,
				steps: [STEP_ID],
			});
			expect(await ids("select id from senly_migrations")).toEqual([]);
			expect(await ids("select id from payment_attempts")).toEqual([]);
		}, 120_000);

		it("runs the step when the schema is already up to date", async () => {
			expect(await run(["migrate", "--yes", "--json"], "174379")).toBe(0);
			expect(document().outcome).toBe("applied");
			expect(document().migration).toMatchObject({
				upToDate: true,
				applied: 0,
				steps: [STEP_ID],
			});
			expect(await ids("select id from senly_migrations")).toEqual([STEP_ID]);
			expect(
				await ids("select payment_intent_id as id from payment_attempts"),
			).toEqual([INTENT]);
			expect(
				await ids("select target as id from senly_migration_state"),
			).toEqual([]);
		}, 120_000);
	},
);
