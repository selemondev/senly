import type { MigrationPlan, QueryFn } from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { Client } from "pg";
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

import { applyPlan } from "../../../cli/src/commands/migrate";
import { CliError } from "../../../cli/src/core/errors";

type DialectName = "postgres" | "mysql";

const schema = buildSchema({
	schemaVersion: SENLY_SCHEMA_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_SCHEMA_VERSION).tables,
	plugins: [],
});

const UNIQUE_INDEX = "ledger_findings_finding_key_idx";
const PLAIN_INDEX = "ledger_findings_resolved_at_idx";

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"a migration that adds a unique index over duplicate rows",
	() => {
		let pg: TestDatabase;
		let pgClient: Client;
		let mysql: MySQLHarness;
		const queries = {} as Record<DialectName, QueryFn>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await pg.pool.query("create database senly_duplicates");
			pgClient = new Client({
				connectionString: pg.connectionString.replace(
					/\/senly_test$/,
					"/senly_duplicates",
				),
			});
			await pgClient.connect();
			queries.postgres = async (sql, params) => {
				const result = await pgClient.query(sql, params ? [...params] : []);
				return { rows: result.rows ?? [] };
			};
			queries.mysql = async (sql, params) => {
				const [rows] = await mysql.connection.query(sql, params);
				// SAFETY: a select resolves to row objects; DDL resolves to a result header.
				return {
					rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [],
				};
			};
		}, 600_000);

		afterAll(async () => {
			await pgClient?.end().catch(() => {});
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const plan = async (dialect: DialectName): Promise<MigrationPlan> =>
			diffSchema({
				schema,
				live: await introspect({ dialect, query: queries[dialect] }),
				dialect,
				acceptDataLoss: false,
			});

		const liveIndexes = async (dialect: DialectName): Promise<string[]> => {
			const result =
				dialect === "postgres"
					? await queries.postgres(
							"select indexname as name from pg_indexes where schemaname = current_schema() and tablename = 'ledger_findings'",
						)
					: await queries.mysql(
							"select distinct index_name as name from information_schema.statistics where table_schema = database() and table_name = 'ledger_findings'",
						);
			return result.rows.map((row) => String(row.name)).sort();
		};

		const apply = (dialect: DialectName, migration: MigrationPlan) =>
			applyPlan(
				dialect,
				queries[dialect],
				migration.session,
				migration.statements,
				"senly migrate",
			);

		const insertFinding = (dialect: DialectName, id: string) =>
			dialect === "postgres"
				? queries.postgres(
						`insert into ledger_findings (id, finding_key, invariant, severity, detail, evidence)
						 values ($1, 'same-key', 'I1', 'high', 'duplicate', '{}')`,
						[id],
					)
				: queries.mysql(
						`insert into ledger_findings (id, finding_key, invariant, severity, detail, evidence)
						 values (?, 'same-key', 'I1', 'high', 'duplicate', '{}')`,
						[id],
					);

		it.each(["postgres", "mysql"] as const)(
			"%s: reports the failure, then finishes on the next run after the duplicates are removed",
			async (dialect) => {
				const run = queries[dialect];
				const empty = await plan(dialect);
				expect(empty.refusals).toEqual([]);
				await apply(dialect, empty);
				expect((await plan(dialect)).upToDate).toBe(true);

				if (dialect === "postgres") {
					await run(`drop index "${UNIQUE_INDEX}"`);
					await run(`drop index "${PLAIN_INDEX}"`);
				} else {
					await run(
						`alter table \`ledger_findings\` drop index \`${UNIQUE_INDEX}\``,
					);
					await run(
						`alter table \`ledger_findings\` drop index \`${PLAIN_INDEX}\``,
					);
				}
				const firstId = "00000000-0000-4000-8000-0000000000a1";
				const secondId = "00000000-0000-4000-8000-0000000000a2";
				await insertFinding(dialect, firstId);
				await insertFinding(dialect, secondId);

				const broken = await plan(dialect);
				expect(broken.refusals).toEqual([]);
				const plained = broken.statements.findIndex((entry) =>
					entry.sql.includes(PLAIN_INDEX),
				);
				const uniqued = broken.statements.findIndex((entry) =>
					entry.sql.includes(UNIQUE_INDEX),
				);
				expect(plained).toBeGreaterThanOrEqual(0);
				expect(uniqued).toBeGreaterThanOrEqual(0);

				const failure = await apply(dialect, broken).then(
					() => null,
					(error: unknown) => error,
				);

				expect(failure).toBeInstanceOf(CliError);
				expect(failure).toMatchObject({ reason: "migration_failed" });
				const state = (failure as CliError).rows.find(
					([label]) => label === "State",
				)?.[1];
				const inPlace = (failure as CliError).data.applied;
				const indexes = await liveIndexes(dialect);
				if (dialect === "postgres") {
					expect(state).toBe("Nothing was changed.");
					expect(inPlace).toBe(0);
					expect(indexes).not.toContain(PLAIN_INDEX);
					expect(indexes).not.toContain(UNIQUE_INDEX);
				} else {
					expect(inPlace).toBe(uniqued);
					expect(state).toContain(
						`${uniqued} of ${broken.statements.length} changes are in place`,
					);
					expect(state).toContain("MySQL saves each change as it runs");
					expect(indexes).not.toContain(UNIQUE_INDEX);
					expect(indexes.includes(PLAIN_INDEX)).toBe(plained < uniqued);
				}

				await run(`delete from ledger_findings where id = '${secondId}'`);
				const resumed = await plan(dialect);
				expect(resumed.refusals).toEqual([]);
				if (dialect === "mysql" && plained < uniqued) {
					expect(resumed.statements.length).toBeLessThan(
						broken.statements.length,
					);
					expect(
						resumed.statements.some((entry) => entry.sql.includes(PLAIN_INDEX)),
					).toBe(false);
				} else {
					expect(resumed.statements.length).toBe(broken.statements.length);
				}

				await apply(dialect, resumed);

				expect(await liveIndexes(dialect)).toEqual(
					expect.arrayContaining([PLAIN_INDEX, UNIQUE_INDEX]),
				);
				const final = await plan(dialect);
				expect(final.statements.map((entry) => entry.sql)).toEqual([]);
				expect(final.upToDate).toBe(true);
			},
			300_000,
		);
	},
);
