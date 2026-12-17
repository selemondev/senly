import { describe, expect, it } from "vitest";

import { assertReadOnlyQuery, rawSql, sqlQuery } from "@/core/db/sql-query";

describe("assertReadOnlyQuery", () => {
	it("accepts one SELECT or WITH statement, with values passed as parameters", () => {
		for (const query of [
			sqlQuery`SELECT currency FROM ledger_entries WHERE source_id = ${"x; DROP TABLE refunds"}`,
			rawSql("\n  with totals AS (SELECT 1 AS n) SELECT n FROM totals"),
			rawSql("SELECT updated_at, deleted_at FROM invoices"),
		]) {
			expect(assertReadOnlyQuery(query)).toBe(query);
		}
	});

	it("rejects any statement that could write, lock or run a second statement", () => {
		for (const text of [
			"DELETE FROM ledger_entries",
			"UPDATE invoices SET tax = 0",
			"WITH gone AS (DELETE FROM refunds RETURNING id) SELECT id FROM gone",
			"SELECT * INTO copy FROM invoices",
			"SELECT id FROM invoices FOR UPDATE",
			"SELECT id FROM invoices LOCK IN SHARE MODE",
			"SELECT 1; DROP TABLE invoices",
			"EXPLAIN ANALYZE DELETE FROM invoices",
		]) {
			expect(() => assertReadOnlyQuery(rawSql(text)), text).toThrow(
				"read-only SELECT or WITH statement",
			);
		}
	});
});
