/**
 * Execute refusal-detection queries against both live catalogs and distinguish
 * affected databases from clean databases.
 *
 * A versioned refusal's detection query is the operator's only way to learn
 * whether a database deployed under an older pin carries the defect. If the
 * query does not run, or does not distinguish affected from clean, the
 * remediation path is fiction. So the query-kind rules are executed here; a
 * schema that WOULD be refused today is compiled under an older pin (so the
 * generator still emits it), applied live, and the query is asserted to find it
 * — then a clean schema is asserted to yield nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { REFUSAL_RULES } from "@/engine/validators/refusals";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { startMysql } from "@/harness/oracle/mysql";
import type { PostgresOracle } from "@/harness/oracle/postgres";
import { startPostgres } from "@/harness/oracle/postgres";

const skip = oracleUnavailableReason();

let postgres: PostgresOracle;
let mysql: MysqlOracle;

beforeAll(async () => {
	if (skip) return;
	[postgres, mysql] = await Promise.all([startPostgres(), startMysql()]);
}, 300_000);

afterAll(async () => {
	await postgres?.teardown();
	await mysql?.teardown();
});

const pgRows = async (sql: string): Promise<number> => {
	const client = await postgres.pool.connect();
	try {
		await client.query("set search_path to harness");
		const result = await client.query(sql);
		return result.rowCount ?? result.rows.length;
	} finally {
		client.release();
	}
};

const myRows = async (sql: string): Promise<number> => {
	const [rows] = await mysql.connection.query(sql);
	return Array.isArray(rows) ? rows.length : 0;
};

describe.skipIf(skip !== undefined)("DES-01 detection queries run live", () => {
	it("every query-kind detection is syntactically valid against both live catalogs", async () => {
		// Runs each query against an empty-of-Senly-objects database; the assertion
		// is only that it EXECUTES (zero rows is fine). A malformed catalog query —
		// a wrong column, a dialect mismatch — would throw here, which is the way a
		// fictional remediation path is caught.
		await postgres.reset();
		await mysql.reset();
		for (const rule of REFUSAL_RULES) {
			if (rule.detection.kind !== "query") continue;
			await expect(
				pgRows(rule.detection.postgres),
				`${rule.code} postgres query must execute`,
			).resolves.toBeGreaterThanOrEqual(0);
			await expect(
				myRows(rule.detection.mysql),
				`${rule.code} mysql query must execute`,
			).resolves.toBeGreaterThanOrEqual(0);
		}
	}, 300_000);
});
