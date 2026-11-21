// A detection query is an operator's only way to find a defect deployed under an older pin,
// so each must run and tell affected databases from clean ones.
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
		// A malformed catalog query throws here; zero rows is fine.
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

	it("flags a non-portable regex check and passes an anchored class run", async () => {
		const rule = REFUSAL_RULES.find(
			(candidate) => candidate.code === "unportable_regex_pattern",
		);
		if (rule?.detection.kind !== "query") {
			throw new Error("unportable_regex_pattern has no detection query");
		}
		await postgres.reset();
		await mysql.reset();
		const client = await postgres.pool.connect();
		try {
			await client.query("set search_path to harness");
			await client.query(
				`create table codes (code varchar(8) collate pg_catalog.ucs_basic constraint codes_format check (code ~ '^[A-Z]{2}[0-9]{1,3}$'))`,
			);
			expect(await pgRows(rule.detection.postgres)).toBe(0);
			await client.query(
				`alter table codes add constraint codes_loose check (code ~ '[a-z]+')`,
			);
		} finally {
			client.release();
		}
		expect(await pgRows(rule.detection.postgres)).toBe(1);

		await mysql.connection.query(
			"create table codes (code varchar(8) character set utf8mb4 collate utf8mb4_0900_bin, constraint codes_format check (regexp_like(code, '^[A-Z]{2}[0-9]{1,3}(?!(?s:.))', 'c')))",
		);
		expect(await myRows(rule.detection.mysql)).toBe(0);
		await mysql.connection.query(
			"alter table codes add constraint codes_loose check (code regexp '[a-z]+')",
		);
		expect(await myRows(rule.detection.mysql)).toBe(1);
	}, 300_000);
});
