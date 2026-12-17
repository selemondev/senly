import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { Pool } from "pg";
import { describe, expect, it, beforeAll, afterAll } from "vitest";

import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";

import { SecretRedactor } from "../../../mcp/src/security/secret-redactor";
import {
	createPostgresReadOnlyExecutor,
	ReadOnlySqlGuard,
} from "../../../mcp/src/security/sql-guard";

describe.skipIf(integrationUnavailableReason() !== null)(
	"MCP reporting on PostgreSQL",
	() => {
		const role = "mcp_reader_" + randomBytes(8).toString("hex");
		const password = randomBytes(18).toString("hex");
		const report = "SELECT * FROM senly_mcp.payment_counts ORDER BY day";
		let kit: TestDatabase;
		let reader: Pool;
		const guard = new ReadOnlySqlGuard({ redactor: new SecretRedactor({}) });
		beforeAll(async () => {
			kit = await createTestDatabase();
			const setup = readFileSync(
				new URL("../../../mcp/src/security/reporting.sql", import.meta.url),
				"utf8",
			);
			await kit.pool.query(setup.replaceAll("senly_mcp_reader", role));
			await kit.pool.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
			const url = new URL(kit.connectionString);
			url.username = role;
			url.password = password;
			reader = new Pool({ connectionString: url.href, max: 1 });
			await kit.pool.query(`
 INSERT INTO customers(id, first_name, email, updated_at) VALUES(gen_random_uuid(),'Private','private@example.org',now());
 INSERT INTO payment_intents(id,customer_id,currency,amount,created_at)
 SELECT gen_random_uuid(),customers.id, 'KES', 100, '2026-01-01'::timestamptz + n * interval '1 day'
 FROM customers CROSS JOIN generate_series(0,501) n`);
		}, 120000);
		afterAll(async () => {
			await reader?.end();
			if (!kit) return;
			try {
				await kit.pool.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
			} finally {
				await kit.teardown();
			}
		}, 120000);
		it("reads only daily counts and caps results in PostgreSQL", async () => {
			const execute = createPostgresReadOnlyExecutor(reader);
			const result = await guard.execute(execute, report, 999);
			expect(result.rowCount).toBe(500);
			expect(result.truncated).toBe(true);
			expect(result.rows[0]).toEqual({
				day: "2026-01-01",
				currency: "KES",
				status: "REQUIRES_CONFIRMATION",
				records: "1",
			});
			expect(
				await guard.execute(
					execute,
					"SELECT currency FROM senly_mcp.invoice_counts",
				),
			).toMatchObject({ rowCount: 0 });
		});
		it("denies raw, aliased and derived reads at the database", async () => {
			for (const sql of [
				"SELECT * FROM customers",
				"SELECT email AS status FROM customers",
				"SELECT lower(email) AS status FROM customers",
				"SELECT metadata FROM payment_intents",
				"SELECT * FROM invoices",
			]) {
				await expect(reader.query(sql)).rejects.toMatchObject({
					code: "42501",
				});
			}
		});
		it("rejects administrator connections and unexpected column grants", async () => {
			await expect(
				guard.execute(createPostgresReadOnlyExecutor(kit.pool), report),
			).rejects.toThrow("dedicated reporting role");
			await kit.pool.query(`GRANT SELECT(email) ON customers TO ${role}`);
			try {
				await expect(
					guard.execute(createPostgresReadOnlyExecutor(reader), report),
				).rejects.toThrow("dedicated reporting role");
			} finally {
				await kit.pool.query(`REVOKE SELECT(email) ON customers FROM ${role}`);
			}
		});
		it("cancels a blocked report and rolls back before reusing the connection", async () => {
			const lock = await kit.pool.connect();
			const execute = createPostgresReadOnlyExecutor(reader);
			try {
				await lock.query("BEGIN");
				await lock.query("LOCK TABLE payment_intents IN ACCESS EXCLUSIVE MODE");
				await expect(
					execute(report, { maxRows: 2, statementTimeoutMs: 150 }),
				).rejects.toMatchObject({ code: "57014" });
			} finally {
				await lock.query("ROLLBACK");
				lock.release();
			}
			expect(
				await execute(report, { maxRows: 2, statementTimeoutMs: 5000 }),
			).toHaveLength(2);
		});
	},
);
