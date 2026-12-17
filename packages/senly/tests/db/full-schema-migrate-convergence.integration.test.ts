import type { MigrationPlan, QueryFn } from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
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

type QueryRow = Awaited<ReturnType<QueryFn>>["rows"][number];

const schema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"senly migrate with the full billing schema",
	() => {
		let pg: TestDatabase;
		let emptyPg: Pool;
		let mysql: MySQLHarness;
		let queries: Record<"postgres" | "mysql", QueryFn>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			emptyPg = new Pool({
				connectionString: await pg.createSiblingDatabase("senly_empty"),
			});
			queries = {
				postgres: async (sql, params) => {
					const result = await emptyPg.query<QueryRow>(sql, params);
					return { rows: result.rows ?? [] };
				},
				mysql: async (sql, params) => {
					const [rows] = await mysql.connection.query(sql, params);
					if (!Array.isArray(rows)) {
						return { rows: [] };
					}
					// SAFETY: a select resolves to row objects matching QueryRow; DDL resolves to a result header.
					return { rows: rows as QueryRow[] };
				},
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

		it.each(["postgres", "mysql"] as const)(
			"%s: an invoice index that lost its predicate is rebuilt, then a second run has nothing to do",
			async (dialect) => {
				const run = queries[dialect];
				if (dialect === "postgres") {
					await run(
						'drop index "invoices_number_idx"; create unique index "invoices_number_idx" on "invoices" ("number")',
					);
					await run(
						'drop index "invoices_subscription_period_idx"; create unique index "invoices_subscription_period_idx" on "invoices" ("subscription_id", "period_start") where ("subscription_id" is not null) and ("period_start" is not null) and ("status" != \'VOID\')',
					);
				} else {
					await run(
						"alter table `invoices` modify column `senly_invoices_subscription_period_idx` tinyint generated always as (case when `status` != 'VOID' then 1 else null end) stored",
					);
				}
				const repair = await plan(dialect);
				expect(repair.refusals).toEqual([]);
				expect(repair.upToDate).toBe(false);
				expect(
					repair.statements
						.filter((entry) => entry.kind !== "registry")
						.every((entry) => entry.table === "invoices"),
				).toBe(true);
				await apply(dialect, repair);
				const again = await plan(dialect);
				expect(again.statements.map((entry) => entry.sql)).toEqual([]);
				expect(again.upToDate).toBe(true);
			},
			180_000,
		);
	},
);
