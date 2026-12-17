// Acceptance cases prove the server accepts the write silently, not that it fails with an unrelated error.
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { diffSchema } from "@/engine/diff/plan";
import { generateSQL } from "@/engine/generators/sql";
import type { QueryFn } from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";
import type { AnyColumnRef, SchemaIR, TableIR } from "@/engine/ir";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { applyMysql, runMysql, startMysql } from "@/harness/oracle/mysql";
import type { PostgresOracle } from "@/harness/oracle/postgres";
import {
	applyPostgres,
	runPostgres,
	startPostgres,
} from "@/harness/oracle/postgres";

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

const applyBoth = async (schema: SchemaIR) => {
	await postgres.reset();
	await mysql.reset();
	return {
		pg: await applyPostgres(
			postgres,
			generateSQL({ dialect: "postgres", schema }).sql,
		),
		my: await applyMysql(mysql, generateSQL({ dialect: "mysql", schema }).sql),
	};
};

/** A hand-built IR for controlled target-specific findings. */
const rawSchema = (tables: TableIR[]): SchemaIR => ({
	kind: "schema",
	tables,
	issues: [],
});

describe.skipIf(skip !== undefined)(
	"tracked findings against live databases",
	() => {
		it("applies two primary-key columns as one compound key on both targets", async () => {
			const table: TableIR = {
				kind: "table",
				name: "tenant_users",
				columns: {
					tenantId: {
						...column.bigint("tenant_id").$ir(),
						primaryKey: true,
						nullable: false,
					},
					userId: {
						...column.bigint("user_id").$ir(),
						primaryKey: true,
						nullable: false,
					},
				},
				indexes: [],
				uniques: [],
				foreignKeys: [],
				checks: [],
			};
			const { pg, my } = await applyBoth(rawSchema([table]));
			expect(
				pg.error,
				`postgres rejected: ${pg.error?.message}`,
			).toBeUndefined();
			expect(my.error, `mysql rejected: ${my.error?.message}`).toBeUndefined();

			await runPostgres(
				postgres,
				"insert into tenant_users (tenant_id, user_id) values (1, 1), (1, 2);",
			);
			const dup = await runPostgres(
				postgres,
				"insert into tenant_users (tenant_id, user_id) values (1, 1);",
			);
			expect(dup.ok, "the composite key must reject a duplicate pair").toBe(
				false,
			);
		}, 300_000);

		it("cascades updates through a CHECK column on both targets", async () => {
			const orgs = defineTable("orgs", { id: column.id() });
			const members = defineTable("members", {
				id: column.id(),
				orgId: column.bigint("org_id").notNull(),
			});
			// Hand-build the shape so a CHECK reads the same foreign-key column that
			// carries `on update cascade`.
			const membersIR: TableIR = {
				...members.$ir(),
				checks: [
					{
						kind: "check",
						name: "members_org_nonneg",
						expression: {
							kind: "binary",
							operator: ">=",
							left: { kind: "column", name: "org_id" },
							right: { kind: "value", value: 0 },
						},
					},
				],
				foreignKeys: [
					{
						kind: "foreign_key",
						name: "members_org_fk",
						columns: [
							{
								kind: "column_ref",
								name: "org_id",
								isNull: () => ({
									kind: "is_null",
									expression: { kind: "column", name: "org_id" },
								}),
								isNotNull: () => ({
									kind: "is_not_null",
									expression: { kind: "column", name: "org_id" },
								}),
							} satisfies AnyColumnRef,
						],
						references: { table: "orgs", columns: ["id"] },
						onUpdate: "cascade",
					},
				],
			};
			const { pg, my } = await applyBoth(rawSchema([orgs.$ir(), membersIR]));
			expect(
				pg.error,
				`postgres rejected: ${pg.error?.message}`,
			).toBeUndefined();
			expect(my.error, `mysql rejected: ${my.error?.message}`).toBeUndefined();

			await runPostgres(
				postgres,
				"insert into orgs (id) values (1); insert into members (id, org_id) values (1, 1);",
			);
			await runMysql(
				mysql,
				"insert into orgs (id) values (1); insert into members (id, org_id) values (1, 1);",
			);
			const pgUpdate = await runPostgres(
				postgres,
				"update orgs set id = 2 where id = 1;",
			);
			const myUpdate = await runMysql(
				mysql,
				"update orgs set id = 2 where id = 1;",
			);
			expect(pgUpdate.ok, pgUpdate.message).toBe(true);
			expect(myUpdate.ok, myUpdate.message).toBe(true);
		}, 300_000);

		it("EXP-015: requiredWhen accepts the row it names, on both targets", async () => {
			const invoices = buildSchema({
				tables: {
					invoices: defineTable(
						"invoices",
						{
							id: column.id(),
							isFinal: column.boolean("is_final"),
							finalizedAt: column.timestamptz("finalized_at"),
						},
						() => [
							{
								kind: "check",
								name: "inv_finalized",
								expression: {
									kind: "logical",
									operator: "or",
									expressions: [
										{
											kind: "binary",
											operator: "!=",
											left: {
												kind: "binary",
												operator: "=",
												left: { kind: "column", name: "is_final" },
												right: { kind: "value", value: true },
											},
											right: { kind: "value", value: true },
										},
										{
											kind: "is_not_null",
											expression: {
												kind: "column",
												name: "finalized_at",
											},
										},
									],
								},
							},
						],
					),
				},
			});
			const { pg, my } = await applyBoth(invoices);
			expect(pg.error?.message).toBeUndefined();
			expect(my.error?.message).toBeUndefined();

			// `(NULL = true) != true` is NULL, and a CHECK passes unless FALSE, so this "requiredWhen" row is accepted.
			const pgInsert = await runPostgres(
				postgres,
				"insert into invoices (is_final, finalized_at) values (NULL, NULL);",
			);
			const myInsert = await runMysql(
				mysql,
				"insert into `invoices` (`is_final`, `finalized_at`) values (NULL, NULL);",
			);
			expect(
				pgInsert.ok,
				"postgres accepts the row requiredWhen names — three-valued logic",
			).toBe(true);
			expect(myInsert.ok, "MySQL accepts it too — the two agree").toBe(true);

			// Control: with is_final = true the row is rejected, so the finding is about NULL specifically.
			const pgReject = await runPostgres(
				postgres,
				"insert into invoices (is_final, finalized_at) values (true, NULL);",
			);
			expect(
				pgReject.ok,
				"is_final = true with no finalized_at must fail",
			).toBe(false);
		}, 300_000);

		it("lowers LIKE patterns and portable regexes to the same semantics on both targets", async () => {
			const patterns = defineTable(
				"portable_patterns",
				{
					id: column.id(),
					value: column.string("value", { length: 64 }),
				},
				(table) => [
					// An authored LIKE pattern reaches SQL verbatim, so `%` is a wildcard.
					check("wildcard_like", table.value.like("ABC%b")),
					check("starts_with_literal", table.value.matches("^ABC")),
				],
			);
			const schema = buildSchema({ tables: { patterns } });
			const { pg, my } = await applyBoth(schema);
			expect(
				pg.error,
				`postgres rejected: ${pg.error?.message}`,
			).toBeUndefined();
			expect(my.error, `mysql rejected: ${my.error?.message}`).toBeUndefined();

			const accepted =
				"insert into portable_patterns (value) values ('ABCxyzb');";
			expect((await runPostgres(postgres, accepted)).ok).toBe(true);
			expect((await runMysql(mysql, accepted)).ok).toBe(true);

			// Right prefix, wrong tail: the LIKE check bites.
			const wrongTail =
				"insert into portable_patterns (value) values ('ABCxyz');";
			expect((await runPostgres(postgres, wrongTail)).ok).toBe(false);
			expect((await runMysql(mysql, wrongTail)).ok).toBe(false);

			// The regex anchor is honoured: a leading character breaks the prefix.
			const unanchored =
				"insert into portable_patterns (value) values ('xABCxyzb');";
			expect((await runPostgres(postgres, unanchored)).ok).toBe(false);
			expect((await runMysql(mysql, unanchored)).ok).toBe(false);
		}, 300_000);

		it("accepts and refuses the same values for an anchored class run on both targets", async () => {
			const classRuns = defineTable(
				"class_runs",
				{
					id: column.id(),
					currency: column.string("currency", { length: 8 }),
					code: column.string("code", { length: 8 }),
				},
				(table) => [
					check("class_runs_currency", table.currency.matches("^[A-Z]{3}$")),
					check("class_runs_code", table.code.matches("^[A-Z]{2}[0-9]{1,3}$")),
				],
			);
			const { pg, my } = await applyBoth(
				buildSchema({ tables: { classRuns } }),
			);
			expect(
				pg.error,
				`postgres rejected: ${pg.error?.message}`,
			).toBeUndefined();
			expect(my.error, `mysql rejected: ${my.error?.message}`).toBeUndefined();

			const outcome = async (field: string, value: string) => {
				const hex = Buffer.from(value, "utf8").toString("hex");
				return {
					postgres: (
						await runPostgres(
							postgres,
							`insert into class_runs (${field}) values (convert_from(decode('${hex}', 'hex'), 'UTF8'));`,
						)
					).ok,
					mysql: (
						await runMysql(
							mysql,
							`insert into class_runs (${field}) values (convert(x'${hex}' using utf8mb4));`,
						)
					).ok,
				};
			};
			const cases: [string, string, boolean][] = [
				["currency", "KES", true],
				["currency", "USD", true],
				["code", "AB1", true],
				["code", "AB123", true],
				["currency", "kes", false],
				["currency", "", false],
				["currency", "KE", false],
				["currency", "KESX", false],
				["currency", "K3S", false],
				["currency", "ÉUR", false],
				["currency", "KES\n", false],
				["currency", "KES\r", false],
				["currency", "KES\u2028", false],
				["code", "AB1\n", false],
				["code", "ab1", false],
				["code", "AB1234", false],
			];
			for (const [field, value, accepted] of cases) {
				expect(
					await outcome(field, value),
					`${field} ${JSON.stringify(value)}`,
				).toEqual({
					postgres: accepted,
					mysql: accepted,
				});
			}
		}, 300_000);

		it("migrates an anchored class-run check on MySQL, and a second migrate plans nothing", async () => {
			const schema = buildSchema({
				tables: {
					classRuns: defineTable(
						"class_runs",
						{
							id: column.id(),
							currency: column.string("currency", { length: 8 }),
						},
						(table) => [
							check(
								"class_runs_currency",
								table.currency.matches("^[A-Z]{3}$"),
							),
						],
					),
				},
			});
			const query: QueryFn = async (sql, params) => {
				const [rows] = await mysql.connection.query<RowDataPacket[]>(
					sql,
					params,
				);
				return {
					rows: Array.isArray(rows) ? rows : [],
				};
			};
			const plan = async () =>
				diffSchema({
					schema,
					live: await introspect({ dialect: "mysql", query }),
					dialect: "mysql",
				});
			await mysql.reset();
			const first = await plan();
			expect(first.refusals).toEqual([]);
			for (const statement of [
				...first.session,
				...first.statements.map((entry) => entry.sql),
			]) {
				await mysql.connection.query(statement);
			}
			const second = await plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		}, 300_000);
	},
);
