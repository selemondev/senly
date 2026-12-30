import { expect } from "vitest";

import type { MySQLHarness } from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";

import { createStudioLanes } from "../../src/server/lanes";

export const verifyConsoleReadOnly = async (
	pool: TestDatabase["pool"] | MySQLHarness["pool"],
	table: "app_notes" | "notes",
) => {
	const { database } = createStudioLanes({
		environment: "development",
		instance: { options: { database: pool } },
		apiVersion: "2026-11-26",
		source: "fixture",
		readOnly: false,
	});
	try {
		const schema = await database.schema();
		expect(schema.readOnly).toBe(true);
		const run = (sql: string) =>
			database.query({
				sql,
				runId: "protected-write",
				confirmationToken: "wrt_0123456789abcdef",
			});
		for (const sql of [
			"update payment_intents set amount=1",
			"delete from invoices",
			"insert into ledger_entries (amount) values (1)",
			`select 1; update ${table} set title='changed'`,
			"delete from refunds",
			"update payouts set status='SUCCEEDED'",
			"update transactions set amount=1",
			"delete from customer_balance_transactions",
		]) {
			await expect(run(sql)).rejects.toMatchObject({
				code: "read_only_connector",
			});
		}
		const result = await run(`select title from ${table} where title='alpha'`);
		expect(result.statements[0]?.rows).toHaveLength(1);
	} finally {
		await database.close();
	}
};
