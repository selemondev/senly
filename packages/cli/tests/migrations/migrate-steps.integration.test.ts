import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { schemaWithout } from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";
import {
	LOWERCASE_EMAILS_STEP,
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";

useNpxRunner();

const STEP_ID = LOWERCASE_EMAILS_STEP.id;
const CUSTOMER = "01937a00-0000-7000-8000-000000000001";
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

		const run = async (args: string[]): Promise<number> => {
			last = await runMain([...args, "--cwd", cwd, "--config", "billing.ts"]);
			return last.code;
		};
		const document = () => JSON.parse(last.stdout);
		const ids = async (sql: string) =>
			(await pool.query(sql)).rows.map((row) => String(row.id));

		beforeAll(async () => {
			server = await createTestDatabase();
			const stepsDatabaseUrl =
				await server.createSiblingDatabase("senly_steps");
			// SAFETY: the harness pool is a pg Pool; this package has no direct pg dependency.
			const Pool = server.pool.constructor as new (config: {
				connectionString: string;
				max: number;
			}) => TestDatabase["pool"];
			pool = new Pool({
				connectionString: stepsDatabaseUrl,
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
			useMigrationSteps([LOWERCASE_EMAILS_STEP]);
		}, 300_000);

		afterAll(async () => {
			useShippedMigrationSteps();
			Reflect.deleteProperty(globalThis, DATABASE_KEY);
			await pool?.end();
			await server?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("generate warns that the SQL file leaves out the pending step", async () => {
			expect(await run(["generate", "--yes", "--json"])).toBe(0);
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

		it("lists pending steps on --dry-run and changes nothing", async () => {
			expect(await run(["migrate", "--yes", "--json"])).toBe(0);
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'Amina@Example.com')",
				[CUSTOMER],
			);
			await pool.query("delete from senly_migrations");

			expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
			expect(document().outcome).toBe("planned");
			expect(document().migration).toMatchObject({
				upToDate: true,
				dryRun: true,
				steps: [STEP_ID],
			});
			expect(await ids("select id from senly_migrations")).toEqual([]);
			expect(await ids("select email as id from customers")).toEqual([
				"Amina@Example.com",
			]);
		}, 120_000);

		it("runs the step when the schema is already up to date", async () => {
			expect(await run(["migrate", "--yes", "--json"])).toBe(0);
			expect(document().outcome).toBe("applied");
			expect(document().migration).toMatchObject({
				upToDate: true,
				applied: 0,
				steps: [STEP_ID],
			});
			expect(await ids("select id from senly_migrations")).toEqual([STEP_ID]);
			expect(await ids("select email as id from customers")).toEqual([
				"amina@example.com",
			]);
			expect(
				await ids("select target as id from senly_migration_state"),
			).toEqual([]);
			expect(
				(
					await pool.query(
						"select to_regclass('public.payment_attempts')::text as attempts, to_regclass('public.payment_attempt_payer_proofs')::text as proofs",
					)
				).rows,
			).toEqual([{ attempts: "payment_attempts", proofs: null }]);
		}, 120_000);
	},
);
