import type { MigrationPlan, QueryFn } from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const schema = buildSchema({
	schemaVersion: SENLY_SCHEMA_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_SCHEMA_VERSION).tables,
	plugins: [],
});

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"senly migrate with the full billing schema",
	() => {
		let pg: TestDatabase;
		let emptyPg: Pool;
		let mysql: MySQLHarness;
		const queries = {} as Record<"postgres" | "mysql", QueryFn>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await pg.pool.query("create database senly_empty");
			emptyPg = new Pool({
				connectionString: pg.connectionString.replace(
					/\/senly_test$/,
					"/senly_empty",
				),
			});
			queries.postgres = async (sql, params) => {
				const result = await emptyPg.query(sql, params as unknown[]);
				return { rows: result.rows ?? [] };
			};
			queries.mysql = async (sql, params) => {
				const [rows] = await mysql.connection.query(sql, params);
				// SAFETY: a select resolves to row objects; DDL resolves to a result header.
				return {
					rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [],
				};
			};
		}, 240_000);

		afterAll(async () => {
			await emptyPg?.end().catch(() => {});
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const plan = async (
			dialect: "postgres" | "mysql",
		): Promise<MigrationPlan> =>
			diffSchema({
				schema,
				live: await introspect({ dialect, query: queries[dialect] }),
				dialect,
				acceptDataLoss: false,
			});

		const apply = async (
			dialect: "postgres" | "mysql",
			migration: MigrationPlan,
		) => {
			for (const sql of [
				...migration.session,
				...migration.statements.map((entry) => entry.sql),
			]) {
				await queries[dialect](sql);
			}
		};

		it.each(["postgres", "mysql"] as const)(
			"%s: migrating an empty database applies every statement, then a second run has nothing to do",
			async (dialect) => {
				const first = await plan(dialect);
				expect(first.refusals).toEqual([]);
				expect(first.upToDate).toBe(false);
				await apply(dialect, first);
				const second = await plan(dialect);
				expect(second.refusals).toEqual([]);
				expect(second.statements.map((entry) => entry.sql)).toEqual([]);
				expect(second.upToDate).toBe(true);
			},
			180_000,
		);
	},
);
