/**
 * End-to-end proof for the successful-compilation portability contract.
 *
 * This suite runs generated artifacts against the configured PostgreSQL and
 * MySQL release-line images. It verifies scalar-domain and session guarantees
 * that cannot be proved by inspecting generated SQL alone.
 */
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { generateSQL } from "@/engine/generators/sql";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { applyMysql, runMysql, startMysql } from "@/harness/oracle/mysql";
import type {
	PostgresOracle,
	StatementResult,
} from "@/harness/oracle/postgres";
import {
	applyPostgres,
	runPostgres,
	startPostgres,
} from "@/harness/oracle/postgres";

const skip = oracleUnavailableReason();

const portableValues = defineTable("portable_values", {
	id: column.id(),
	localTime: column.timestamp("local_time").notNull(),
	instantTime: column.timestamptz("instant_time").notNull(),
	bigValue: column.bigint("big_value").notNull(),
	payload: column.json("payload").notNull(),
	publicId: column.uuid("public_id").notNull().runtimeDefaultUuidV7(),
	createdAt: column.timestamptz("created_at").notNull().defaultNow(),
});

const schema = buildSchema({ tables: { portableValues } });

let postgres: PostgresOracle;
let mysql: MysqlOracle;

const runBoth = async (
	statement: string,
): Promise<{ postgres: StatementResult; mysql: StatementResult }> => {
	const [pgResult, mysqlResult] = await Promise.all([
		runPostgres(postgres, statement),
		runMysql(mysql, statement),
	]);
	return { postgres: pgResult, mysql: mysqlResult };
};

const expectAcceptedByBoth = async (statement: string): Promise<void> => {
	const results = await runBoth(statement);
	expect(results.postgres, results.postgres.message).toMatchObject({
		ok: true,
	});
	expect(results.mysql, results.mysql.message).toMatchObject({ ok: true });
};

const expectRejectedByBoth = async (statement: string): Promise<void> => {
	const results = await runBoth(statement);
	expect(
		results.postgres,
		"PostgreSQL accepted an out-of-domain value",
	).toMatchObject({
		ok: false,
	});
	expect(results.mysql, "MySQL accepted an out-of-domain value").toMatchObject({
		ok: false,
	});
};

beforeAll(async () => {
	if (skip) return;
	[postgres, mysql] = await Promise.all([startPostgres(), startMysql()]);

	const [pgApplied, mysqlApplied] = await Promise.all([
		applyPostgres(postgres, generateSQL({ dialect: "postgres", schema }).sql),
		applyMysql(mysql, generateSQL({ dialect: "mysql", schema }).sql),
	]);

	expect(
		pgApplied.error,
		`PostgreSQL rejected generated DDL: ${pgApplied.error?.message}`,
	).toBeUndefined();
	expect(
		mysqlApplied.error,
		`MySQL rejected generated DDL: ${mysqlApplied.error?.message}`,
	).toBeUndefined();
}, 600_000);

afterAll(async () => {
	await Promise.all([postgres?.teardown(), mysql?.teardown()]);
});

describe.skipIf(skip !== undefined)(
	"successful-compilation contract on live databases",
	() => {
		it("runs the configured server versions with every required session setting", async () => {
			const pgSession = (
				await postgres.pool.query<{
					version: string;
					strings: string;
					timezone: string;
					datestyle: string;
				}>(`select current_setting('server_version') as version,
                  current_setting('standard_conforming_strings') as strings,
                  current_setting('TimeZone') as timezone,
                  current_setting('DateStyle') as datestyle`)
			).rows[0];
			const [mysqlRows] = await mysql.connection.query<
				(RowDataPacket & {
					version: string;
					charset: string;
					collation: string;
					timezone: string;
					explicitDefaults: number;
					sqlMode: string;
				})[]
			>(`select version() as version,
                @@session.character_set_connection as charset,
                @@session.collation_connection as collation,
                @@session.time_zone as timezone,
                @@session.explicit_defaults_for_timestamp as explicitDefaults,
                @@session.sql_mode as sqlMode`);
			const mysqlSession = mysqlRows[0];

			expect(pgSession?.version).toMatch(/^18\./);
			expect(pgSession).toMatchObject({
				strings: "on",
				timezone: "UTC",
				datestyle: "ISO, YMD",
			});
			expect(mysqlSession?.version).toMatch(/^9\.7\./);
			expect(mysqlSession).toMatchObject({
				charset: "utf8mb4",
				collation: "utf8mb4_0900_bin",
				timezone: "+00:00",
				explicitDefaults: 1,
			});
			expect(mysqlSession?.sqlMode.split(",").sort()).toEqual(
				[
					"ERROR_FOR_DIVISION_BY_ZERO",
					"NO_AUTO_VALUE_ON_ZERO",
					"NO_BACKSLASH_ESCAPES",
					"NO_ENGINE_SUBSTITUTION",
					"NO_ZERO_DATE",
					"NO_ZERO_IN_DATE",
					"STRICT_ALL_TABLES",
				].sort(),
			);
		});

		it("accepts both temporal boundaries, exact bigint values, JSON, and current-time defaults", async () => {
			await expectAcceptedByBoth(`insert into portable_values
        (local_time, instant_time, big_value, payload, public_id)
        values
        ('1000-01-01 00:00:00.000000', '1000-01-01 00:00:00.000000',
         9007199254740993, '{"nested":{"ok":true}}',
         '018f0000-0000-7000-8000-000000000001')`);
			await expectAcceptedByBoth(`insert into portable_values
        (local_time, instant_time, big_value, payload, public_id)
        values
        ('9999-12-31 23:59:59.499999', '9999-12-31 23:59:59.499999',
         -9007199254740993, '{"nested":{"ok":true}}',
         '018f0000-0000-7000-8000-000000000002')`);

			const pg = (
				await postgres.pool.query<{
					count: number;
				}>(`select count(*)::int as count
          from harness.portable_values
          where abs(big_value) = 9007199254740993
            and payload #>> '{nested,ok}' = 'true'
            and created_at is not null`)
			).rows[0];
			const [mysqlRows] = await mysql.connection.query<
				(RowDataPacket & { count: number })[]
			>(`select count(*) as count
          from portable_values
          where abs(big_value) = 9007199254740993
            and json_extract(payload, '$.nested.ok') = true
            and created_at is not null`);

			expect(pg?.count).toBe(2);
			expect(mysqlRows[0]?.count).toBe(2);
		});

		it("rejects values immediately outside both shared temporal domains", async () => {
			const cases = [
				["0999-12-31 23:59:59.999999", "1000-01-01 00:00:00.000000"],
				["9999-12-31 23:59:59.500000", "1000-01-01 00:00:00.000000"],
				["1000-01-01 00:00:00.000000", "0999-12-31 23:59:59.999999"],
				["1000-01-01 00:00:00.000000", "9999-12-31 23:59:59.500000"],
			] as const;

			for (const [localTime, instantTime] of cases) {
				await expectRejectedByBoth(`insert into portable_values
          (local_time, instant_time, big_value, payload, public_id)
          values
          ('${localTime}', '${instantTime}', 1, '{}',
           '018f0000-0000-7000-8000-000000000099')`);
			}
		});

		it("requires raw SQL callers to materialize runtime-generated UUID values", async () => {
			const results = await runBoth(`insert into portable_values
        (local_time, instant_time, big_value, payload)
        values
        ('2026-08-17 12:00:00.000000', '2026-08-17 12:00:00.000000', 1, '{}')`);

			expect(results.postgres).toMatchObject({ ok: false, sqlstate: "23502" });
			expect(results.mysql).toMatchObject({ ok: false, sqlstate: "HY000" });
			expect(results.mysql.message).toContain(
				"Field 'public_id' doesn't have a default value",
			);
		});
	},
);
