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

import { paymentIntentProgressFold } from "../../src/migrations/steps/2026-11-22-02-payment-intent-progress-fold";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";
import {
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";

useNpxRunner();

const CUSTOMER = "01937a00-0000-7000-8000-000000000002";
const INTENT = "01937a00-0000-7000-8000-000000000003";
const DATABASE_KEY = "__senlyRetiringTableDatabase";
const PROGRESS = "payment_intent_progress";

const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { get $schema() { return database.schema; }, options: { database: database.pool } };
`;

interface BillingGlobal {
	schema: unknown;
	pool: unknown;
}

describe.skipIf(integrationUnavailableReason() !== null)(
	"migrate while the payment progress table still waits for its fold step",
	() => {
		let server: TestDatabase;
		let pool: TestDatabase["pool"];
		let cwd: string;
		let last: CliRun;
		const database: BillingGlobal = {
			schema: schemaWithout(["audit_logs"]),
			pool: undefined,
		};

		const run = async (args: string[]): Promise<number> => {
			last = await runMain([...args, "--cwd", cwd, "--config", "billing.ts"]);
			return last.code;
		};
		const tables = async (): Promise<string[]> =>
			(
				await pool.query(
					`select table_name from information_schema.tables where table_schema = 'public' and table_name in ('audit_logs', '${PROGRESS}') order by table_name`,
				)
			).rows.map((row) => String(row.table_name));

		beforeAll(async () => {
			server = await createTestDatabase();
			const url = await server.createSiblingDatabase("senly_retiring");
			// SAFETY: the harness pool is a pg Pool; this package has no direct pg dependency.
			const Pool = server.pool.constructor as new (config: {
				connectionString: string;
				max: number;
			}) => TestDatabase["pool"];
			pool = new Pool({ connectionString: url, max: 5 });
			database.pool = {
				query: (sql: string, params?: unknown[]) => pool.query(sql, params),
				connect: () => pool.connect(),
				end: async () => {},
			};
			Object.assign(globalThis, { [DATABASE_KEY]: database });
			cwd = await mkdtemp(join(tmpdir(), "senly-retiring-table-"));
			await writeFile(join(cwd, "billing.ts"), BILLING);
			useMigrationSteps([]);
			expect(await run(["migrate", "--yes", "--json"])).toBe(0);

			await pool.query(
				`create table ${PROGRESS} (payment_intent_id uuid primary key, latest_attempt_id uuid, amount_received bigint not null default 0)`,
			);
			await pool.query(
				`insert into senly_tables (table_name, owner) values ('${PROGRESS}', 'app')`,
			);
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'amina@example.com')",
				[CUSTOMER],
			);
			await pool.query(
				"insert into payment_intents (currency, id, customer_id, amount, phone_number, payment_provider) values ('KES', $1, $2, 150000, '254708374149', 'DARAJA')",
				[INTENT, CUSTOMER],
			);
			await pool.query(
				`insert into ${PROGRESS} (payment_intent_id, amount_received) values ($1, 150000)`,
				[INTENT],
			);
			database.schema = schemaWithout([]);
		}, 300_000);

		afterAll(async () => {
			useShippedMigrationSteps();
			Reflect.deleteProperty(globalThis, DATABASE_KEY);
			await pool?.end();
			await server?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("refuses the new table as a rename while no pending step retires the progress table", async () => {
			expect(await run(["migrate", "--yes", "--json"])).not.toBe(0);
			expect(last.stdout + last.stderr).toContain("looks like a rename");
			expect(await tables()).toEqual([PROGRESS]);
		}, 120_000);

		it("refuses an explicit rename of the progress table while its fold step is pending", async () => {
			useMigrationSteps([paymentIntentProgressFold]);

			expect(
				await run([
					"migrate",
					"--yes",
					"--json",
					"--rename",
					`${PROGRESS}=audit_logs`,
				]),
			).not.toBe(0);
			expect(JSON.parse(last.stderr).reason).toBe("rename_not_matched");
			expect(await tables()).toEqual([PROGRESS]);
		}, 120_000);

		it("reports the new table as a pending change, not one to review, while the fold step is pending", async () => {
			useMigrationSteps([paymentIntentProgressFold]);

			await run(["doctor", "--json"]);
			expect(JSON.parse(last.stdout).checks).toContainEqual(
				expect.objectContaining({
					id: "schema",
					status: "fail",
					message: "Schema is behind: 18 changes pending",
				}),
			);
			expect(await tables()).toEqual([PROGRESS]);
		}, 120_000);

		it("creates the new table and copies the received amount before dropping the progress table in one run", async () => {
			useMigrationSteps([paymentIntentProgressFold]);

			expect(await run(["migrate", "--yes", "--json"])).toBe(0);
			expect(JSON.parse(last.stdout).migration.steps).toEqual([
				paymentIntentProgressFold.id,
			]);
			expect(await tables()).toEqual(["audit_logs"]);
			expect(
				(
					await pool.query(
						"select amount_received::int as amount_received from payment_intents where id = $1",
						[INTENT],
					)
				).rows,
			).toEqual([{ amount_received: 150_000 }]);
		}, 120_000);
	},
);
