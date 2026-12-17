import type { MigrationPlan, QueryFn } from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";

type QueryRow = Awaited<ReturnType<QueryFn>>["rows"][number];

const schema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

describe.skipIf(mysqlUnavailableReason() !== null)(
	"a MySQL migrate that stops partway",
	() => {
		let mysql: MySQLHarness;
		let query: QueryFn;

		beforeAll(async () => {
			mysql = await createMySQLHarness();
			query = async (sql, params) => {
				const [rows] = await mysql.connection.query(sql, params);
				if (!Array.isArray(rows)) {
					return { rows: [] };
				}
				// SAFETY: a select resolves to row objects matching QueryRow; DDL resolves to a result header.
				return { rows: rows as QueryRow[] };
			};
		}, 240_000);

		afterAll(async () => {
			await mysql?.teardown();
		}, 60_000);

		const plan = async (): Promise<MigrationPlan> =>
			diffSchema({
				schema,
				live: await introspect({ dialect: "mysql", query }),
				dialect: "mysql",
				acceptDataLoss: false,
			});

		const liveTables = async () => {
			const result = await query(
				"select table_name as name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE'",
			);
			return result.rows.map((row) => String(row.name)).sort();
		};

		it("keeps the changes it made, and the next run plans only the rest and ends up to date", async () => {
			const first = await plan();
			expect(first.refusals).toEqual([]);
			const creates = first.statements.filter(
				(entry) => entry.kind === "create",
			);
			expect(creates.length).toBeGreaterThan(10);
			const stopAt = Math.floor(first.statements.length / 2);

			for (const sql of first.session) await query(sql);
			const applied: string[] = [];
			const failure = await (async () => {
				for (const [index, statement] of first.statements.entries()) {
					if (index === stopAt) {
						return query("alter table `senly_no_such_table` add column `x` int")
							.then(() => null)
							.catch((error: Error) => error);
					}
					await query(statement.sql);
					applied.push(statement.sql);
				}
				return null;
			})();
			expect(failure).toBeInstanceOf(Error);
			expect(applied).toHaveLength(stopAt);
			const createdBefore = applied.filter((sql) => /^create table/i.test(sql));
			expect(createdBefore.length).toBeGreaterThan(0);
			expect(await liveTables()).toHaveLength(createdBefore.length);

			const resumed = await plan();
			expect(resumed.refusals).toEqual([]);
			expect(resumed.upToDate).toBe(false);
			const recreated = resumed.statements
				.map((entry) => entry.sql)
				.filter((sql) => createdBefore.includes(sql));
			expect(recreated).toEqual([]);
			expect(resumed.statements.length).toBeLessThan(first.statements.length);

			for (const sql of [
				...resumed.session,
				...resumed.statements.map((entry) => entry.sql),
			]) {
				await query(sql);
			}

			const final = await plan();
			expect(final.statements.map((entry) => entry.sql)).toEqual([]);
			expect(final.upToDate).toBe(true);
		}, 300_000);
	},
);
