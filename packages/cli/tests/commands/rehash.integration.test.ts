import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { refuseUnservableSchema } from "@/core/context/schema-guard";
import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";
import { payerHash } from "@/core/security/instance-key";
import { schemaWithout } from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { payerHashes } from "../../src/migrations/steps/2026-11-24-04-payer-hashes";
import { endpointSecrets } from "../../src/migrations/steps/2026-11-28-15-endpoint-secrets";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";

useNpxRunner();

const CUSTOMER = "01937a00-0000-7000-8000-000000000001";
const METHOD = "01937a00-0000-7000-8000-000000000002";
const PHONE = "+254708374149";
const OLD_SECRET = "rehash-old-instance-secret-0123456789abcdef";
const NEW_SECRET = "rehash-new-instance-secret-fedcba9876543210";
const DATABASE_KEY = "__senlyRehashDatabase";

const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { $schema: database.schema, options: { database: database.pool } };
`;

describe.skipIf(integrationUnavailableReason() !== null)(
	"rehash and the payer hash migrate step on PostgreSQL",
	() => {
		let server: TestDatabase;
		let pool: TestDatabase["pool"];
		let cwd: string;
		let last: CliRun;
		let savedSecret: string | undefined;

		const run = async (args: string[]): Promise<number> => {
			last = await runMain([...args, "--cwd", cwd, "--config", "billing.ts"]);
			return last.code;
		};
		const document = () => JSON.parse(last.stdout);
		const failure = () =>
			JSON.parse(last.stderr.trim().split("\n").at(-1) ?? "");
		const checkSchema = () =>
			refuseUnservableSchema({
				dialect: "postgres",
				rows: async (sql) => (await pool.query(sql)).rows,
			});
		const storedHash = async () =>
			(
				await pool.query(
					"select payer_hash from payment_methods where id = $1",
					[METHOD],
				)
			).rows[0]?.payer_hash;

		beforeAll(async () => {
			savedSecret = process.env.SENLY_SECRET;
			server = await createTestDatabase();
			const url = await server.createSiblingDatabase("senly_rehash");
			// SAFETY: the harness pool is a pg Pool; this package has no direct pg dependency.
			const Pool = server.pool.constructor as new (config: {
				connectionString: string;
				max: number;
			}) => TestDatabase["pool"];
			pool = new Pool({ connectionString: url, max: 5 });
			const shared = {
				query: (sql: string, params?: unknown[]) => pool.query(sql, params),
				connect: () => pool.connect(),
				end: async () => {},
			};
			Object.assign(globalThis, {
				[DATABASE_KEY]: { schema: schemaWithout([]), pool: shared },
			});
			cwd = await mkdtemp(join(tmpdir(), "senly-rehash-"));
			await writeFile(join(cwd, "billing.ts"), BILLING);
		}, 300_000);

		afterAll(async () => {
			if (savedSecret === undefined) delete process.env.SENLY_SECRET;
			else process.env.SENLY_SECRET = savedSecret;
			Reflect.deleteProperty(globalThis, DATABASE_KEY);
			await pool?.end();
			await server?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("migrate refuses to hash without the instance secret and leaves no migrating row", async () => {
			delete process.env.SENLY_SECRET;
			expect(await run(["migrate", "--yes", "--json"])).toBe(0);
			await pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', 'amina@example.com')",
				[CUSTOMER],
			);
			await pool.query(
				"insert into payment_methods (id, customer_id, payment_provider, payer_type, payer_identifier) values ($1, $2, 'DARAJA', 'phone', $3)",
				[METHOD, CUSTOMER, PHONE],
			);
			await pool.query(
				"delete from senly_migrations where id in ($1, $2, $3)",
				[payerHashes.id, endpointSecrets.id, SENLY_SCHEMA_VERSION],
			);

			expect(await run(["migrate", "--json"])).toBe(2);
			const refused = failure();
			expect(refused.reason).toBe("missing_secret");
			expect(refused.next[0].command).toContain("--config billing.ts");
			expect(await storedHash()).toBeNull();
			expect(
				(await pool.query("select target from senly_migration_state")).rows,
			).toEqual([]);
			await expect(checkSchema()).rejects.toMatchObject({
				name: "SchemaVersionMismatchError",
			});
		}, 120_000);

		it("migrate hashes a method saved without a payer hash with the instance secret", async () => {
			process.env.SENLY_SECRET = OLD_SECRET;
			expect(await run(["migrate", "--json"]), last.stderr).toBe(0);
			expect(document().migration.steps).toEqual([
				payerHashes.id,
				endpointSecrets.id,
				SENLY_SCHEMA_VERSION,
			]);
			await checkSchema();
			expect(await storedHash()).toBe(
				payerHash(OLD_SECRET, { type: "phone", value: PHONE }),
			);
		}, 120_000);

		it("rehash refuses without the instance secret and changes nothing", async () => {
			delete process.env.SENLY_SECRET;
			expect(await run(["rehash", "--json"])).toBe(2);
			expect(failure().reason).toBe("missing_secret");
			expect(await storedHash()).toBe(
				payerHash(OLD_SECRET, { type: "phone", value: PHONE }),
			);
		}, 120_000);

		it("rehash rewrites the payer hash with the new instance secret", async () => {
			process.env.SENLY_SECRET = NEW_SECRET;
			expect(await run(["rehash", "--json"])).toBe(0);
			expect(document().rehash).toEqual({ rehashed: 1 });
			expect(await storedHash()).toBe(
				payerHash(NEW_SECRET, { type: "phone", value: PHONE }),
			);
			expect(await run(["rehash", "--json"])).toBe(0);
			expect(document().rehash).toEqual({ rehashed: 0 });
		}, 120_000);
	},
);
