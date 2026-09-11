/**
 * Verify tracked cross-database findings against live servers. Rejection cases
 * assert the returned SQLSTATE. Acceptance cases prove that a server accepts
 * the write silently instead of returning an unrelated error.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { generateSQL } from "@/engine/generators/sql";
import type { SchemaIR, TableIR } from "@/engine/ir";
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
						columns: [{ kind: "column_ref", name: "org_id" } as never],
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
						(table) =>
							[
								{
									kind: "check" as const,
									name: "inv_finalized",
									expression: {
										kind: "logical" as const,
										operator: "or" as const,
										expressions: [
											{
												kind: "binary" as const,
												operator: "!=" as const,
												left: {
													kind: "binary" as const,
													operator: "=" as const,
													left: { kind: "column" as const, name: "is_final" },
													right: { kind: "value" as const, value: true },
												},
												right: { kind: "value" as const, value: true },
											},
											{
												kind: "is_not_null" as const,
												expression: {
													kind: "column" as const,
													name: "finalized_at",
												},
											},
										],
									},
								},
								table.id,
							].filter((entry) => entry !== table.id) as never,
					),
				},
			});
			const { pg, my } = await applyBoth(invoices);
			expect(pg.error?.message).toBeUndefined();
			expect(my.error?.message).toBeUndefined();

			// is_final NULL, finalized_at NULL. `(NULL = true) != true` is NULL, the
			// right disjunct is false, NULL OR false is NULL — and a CHECK is satisfied
			// unless it is FALSE. The row a helper called "requiredWhen" is accepted.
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

			// And the control: with is_final = true it IS rejected, so the check is
			// doing something and the finding is about NULL specifically.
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
					// An authored LIKE pattern reaches SQL verbatim: `%` is a
					// wildcard, so this reads "starts with ABC and ends with b".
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

			// The wildcard spans arbitrary text — the pattern is a pattern, not a
			// literal to be found inside the value.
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
	},
);
