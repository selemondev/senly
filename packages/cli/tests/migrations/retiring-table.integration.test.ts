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

import type { MigrationStep } from "../../src/migrations/step";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";
import {
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";

useNpxRunner();

const CUSTOMER = "01937a00-0000-7000-8000-000000000002";
const DATABASE_KEY = "__senlyRetiringTableDatabase";
const RETIRED = "customer_contacts";

const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { $schema: database.schema, options: { database: database.pool } };
`;

interface BillingGlobal {
	schema: unknown;
	pool: unknown;
}

const FOLD_CONTACTS: MigrationStep = {
	id: "2099-01-01-02-fold-customer-contacts",
	position: "after_diff",
	tables: ["customers"],
	retires: [RETIRED],
	statements: () => [
		{
			sql: `update customers as c set email = r.email from ${RETIRED} as r where r.customer_id = c.id`,
		},
		{ sql: `drop table ${RETIRED}` },
	],
	isApplied: async (query) =>
		(
			await query(
				`select 1 from information_schema.tables where table_schema = current_schema() and table_name = '${RETIRED}'`,
			)
		).rows.length === 0,
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"migrate while a migration step still has to drop a retired table",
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
					`select table_name from information_schema.tables where table_schema = 'public' and table_name in ('audit_logs', '${RETIRED}') order by table_name`,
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
				`create table ${RETIRED} (customer_id uuid primary key, email varchar(255) not null)`,
			);
			await pool.query(
				`insert into senly_tables (table_name, owner) values ('${RETIRED}', 'app')`,
			);
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'old@example.com')",
				[CUSTOMER],
			);
			await pool.query(
				`insert into ${RETIRED} (customer_id, email) values ($1, 'amina@example.com')`,
				[CUSTOMER],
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

		it("refuses the new table as a rename while no pending step retires the old one", async () => {
			expect(await run(["migrate", "--yes", "--json"])).not.toBe(0);
			expect(last.stdout + last.stderr).toContain("looks like a rename");
			expect(await tables()).toEqual([RETIRED]);
		}, 120_000);

		it("creates the new table and runs the step that copies and drops the retired one in the same run", async () => {
			useMigrationSteps([FOLD_CONTACTS]);

			expect(await run(["migrate", "--yes", "--json"])).toBe(0);
			expect(JSON.parse(last.stdout).migration.steps).toEqual([
				FOLD_CONTACTS.id,
			]);
			expect(await tables()).toEqual(["audit_logs"]);
			expect(
				(
					await pool.query("select email from customers where id = $1", [
						CUSTOMER,
					])
				).rows,
			).toEqual([{ email: "amina@example.com" }]);
		}, 120_000);
	},
);
