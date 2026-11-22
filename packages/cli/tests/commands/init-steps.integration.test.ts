import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { refuseUnservableSchema } from "@/core/context/schema-guard";
import { schemaWithout } from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { type CliRun, runMain } from "../support/cli";

const STEP_ID = "2026-11-20-01-payment-attempts-backfill";
const CUSTOMER = "01937a00-0000-7000-8000-000000000001";
const INTENT = "01937a00-0000-7000-8000-000000000101";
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

		const init = async (account: string | undefined): Promise<number> => {
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", account);
			try {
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
			} finally {
				vi.unstubAllEnvs();
			}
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
			Reflect.deleteProperty(globalThis, "__senlyInitStepsDatabase");
			await pool?.end();
			await server?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("records every migration step on an empty database, so the app starts", async () => {
			expect(await init(undefined)).toBe(0);
			expect(JSON.parse(last.stdout).migration).toMatchObject({
				ran: true,
				upToDate: false,
			});
			expect(await ids("select id from senly_migrations")).toEqual([STEP_ID]);
			await expect(refuseUnservableSchema(reader)).resolves.toBeUndefined();
		}, 180_000);

		it("runs a pending step on a database that already has the tables", async () => {
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'amina@example.com')",
				[CUSTOMER],
			);
			await pool.query(
				`insert into payment_intents (id, customer_id, amount, phone_number, payment_provider, status, provider_metadata) values ($1, $2, 150000, '254708374149', 'DARAJA', 'PROCESSING', '{"initiation_attempt":"att-1"}')`,
				[INTENT, CUSTOMER],
			);
			await pool.query("delete from senly_migrations");

			expect(await init("174379")).toBe(0);
			expect(JSON.parse(last.stdout).migration).toMatchObject({
				upToDate: true,
			});
			expect(await ids("select id from senly_migrations")).toEqual([STEP_ID]);
			expect(
				await ids("select payment_intent_id as id from payment_attempts"),
			).toEqual([INTENT]);
			await expect(refuseUnservableSchema(reader)).resolves.toBeUndefined();
		}, 180_000);
	},
);
