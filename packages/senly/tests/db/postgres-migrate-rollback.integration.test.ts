import type {
	MigrationPlan,
	PlannedStatement,
	QueryFn,
} from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { applyPlan } from "../../../cli/src/commands/migrate";
import { CliError } from "../../../cli/src/core/errors";

const schema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

const FAILING_STATEMENT =
	'alter table "senly_no_such_table" add column "x" int';
const ENUM_CREATE = /^create type "?(\w+)"? as enum/i;
const ADD_VALUE = /^alter type\b.*\badd value\b/is;
const CREATE_TABLE = /^create table/i;

const createsTable = (entry: PlannedStatement): boolean =>
	entry.kind === "create" && CREATE_TABLE.test(entry.sql);

const addsEnumValue = (entry: PlannedStatement): boolean =>
	ADD_VALUE.test(entry.sql);

describe.skipIf(integrationUnavailableReason() !== null)(
	"a PostgreSQL migrate whose last statement fails",
	() => {
		let pg: TestDatabase;
		let client: Client;
		let query: QueryFn;

		beforeAll(async () => {
			pg = await createTestDatabase();
			await pg.pool.query("create database senly_rollback");
			client = new Client({
				connectionString: pg.connectionString.replace(
					/\/senly_test$/,
					"/senly_rollback",
				),
			});
			await client.connect();
			query = async (sql, params) => {
				const result = await client.query(sql, params ? [...params] : []);
				return { rows: result.rows };
			};
		}, 240_000);

		afterAll(async () => {
			await client?.end().catch(() => {});
			await pg?.teardown();
		}, 60_000);

		const plan = async (): Promise<MigrationPlan> =>
			diffSchema({
				schema,
				live: await introspect({ dialect: "postgres", query }),
				dialect: "postgres",
				acceptDataLoss: false,
			});

		const liveTables = async (): Promise<string[]> => {
			const result = await query(
				"select table_name as name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE'",
			);
			return result.rows.map((row) => String(row.name)).sort();
		};

		const enumLabels = async (name: string): Promise<string[]> => {
			const result = await query(
				"select e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = $1 order by e.enumsortorder",
				[name],
			);
			return result.rows.map((row) => String(row.label));
		};

		it("leaves none of the plan's tables, keeps the enum value added before the transaction, and finishes on the next run", async () => {
			const first = await plan();
			expect(first.refusals).toEqual([]);
			const enumCreate = first.statements.find((entry) =>
				ENUM_CREATE.test(entry.sql),
			);
			if (!enumCreate) throw new Error("the schema plans no enum type");
			const typeName = ENUM_CREATE.exec(enumCreate.sql)?.[1] ?? "";
			const labels = [...enumCreate.sql.matchAll(/'([^']*)'/g)].map((match) =>
				String(match[1]),
			);
			expect(typeName).not.toBe("");
			expect(labels.length).toBeGreaterThan(1);
			const staleLabels = labels.slice(0, -1);
			const missingLabel = labels.slice(-1);

			await query(
				`create type "${typeName}" as enum (${staleLabels
					.map((label) => `'${label}'`)
					.join(", ")})`,
			);
			expect(await enumLabels(typeName)).toEqual(staleLabels);

			const second = await plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.filter(addsEnumValue)).toHaveLength(1);
			const tablesPlanned = second.statements.filter(createsTable).length;
			expect(tablesPlanned).toBeGreaterThan(10);
			const last = second.statements.at(-1);
			if (!last) throw new Error("the plan has no statements");

			const failure = await applyPlan(
				"postgres",
				query,
				second.session,
				[
					...second.statements.slice(0, -1),
					{ ...last, sql: FAILING_STATEMENT },
				],
				"senly migrate",
			).then(
				() => null,
				(error: Error) => error,
			);

			expect(failure).toBeInstanceOf(CliError);
			expect(failure).toMatchObject({ reason: "migration_failed" });
			expect(await liveTables()).toEqual([]);
			expect(await enumLabels(typeName)).toEqual([
				...staleLabels,
				...missingLabel,
			]);
			const open = await query("select txid_current_if_assigned() as id");
			expect(open.rows[0]?.id).toBeNull();

			const resumed = await plan();
			expect(resumed.refusals).toEqual([]);
			expect(resumed.upToDate).toBe(false);
			expect(resumed.statements.filter(addsEnumValue)).toEqual([]);
			expect(resumed.statements.filter(createsTable)).toHaveLength(
				tablesPlanned,
			);

			await applyPlan(
				"postgres",
				query,
				resumed.session,
				resumed.statements,
				"senly migrate",
			);

			expect((await liveTables()).length).toBeGreaterThanOrEqual(tablesPlanned);
			const final = await plan();
			expect(final.statements.map((entry) => entry.sql)).toEqual([]);
			expect(final.upToDate).toBe(true);
		}, 300_000);
	},
);
