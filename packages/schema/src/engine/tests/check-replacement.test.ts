import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check } from "@/builder/constraints";
import { inArray } from "@/builder/expressions";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { diffSchema } from "@/engine/diff/plan";
import type { MigrationPlan } from "@/engine/diff/plan";
import { generateSQL } from "@/engine/generators/sql";
import { introspect } from "@/engine/introspect/index";
import type { LiveSchema, QueryFn } from "@/engine/introspect/index";
import type { SchemaInput } from "@/engine/ir";

const quotes = (modes: string[] | null) =>
	buildSchema({
		tables: {
			quotes: defineTable(
				"quotes",
				{
					id: column.id(),
					mode: column.string("mode", { length: 16 }).notNull(),
				},
				(table) =>
					modes === null
						? []
						: [check("quotes_mode_check", inArray(table.mode, modes))],
			),
		},
	});

let db: PGlite;
let query: QueryFn;

beforeAll(async () => {
	db = new PGlite();
	query = (sql, params) => db.query(sql, params);
	await db.waitReady;
}, 60_000);

beforeEach(async () => {
	await db.exec("drop schema public cascade; create schema public;");
});

afterAll(async () => {
	await db.close();
});

const plan = async (target: SchemaInput): Promise<MigrationPlan> =>
	diffSchema({
		schema: target,
		live: await introspect({ dialect: "postgres", query }),
		dialect: "postgres",
	});

const apply = async (migration: MigrationPlan): Promise<void> => {
	for (const statement of [
		...migration.session,
		...migration.statements.map((entry) => entry.sql),
	]) {
		await db.exec(statement);
	}
};

const create = async (target: SchemaInput): Promise<void> => {
	for (const statement of generateSQL({
		dialect: "postgres",
		schema: target,
	}).sql) {
		await db.exec(statement);
	}
	await apply(await plan(target));
};

const ddl = (migration: MigrationPlan) =>
	migration.statements.filter((entry) => entry.kind !== "registry");

describe("replacing changed check constraints on PostgreSQL", () => {
	it("replaces a check whose allowed values changed, so the new value inserts", async () => {
		await create(quotes(["PAYMENT"]));
		await expect(
			db.exec(`insert into quotes (mode) values ('SUBSCRIPTION')`),
		).rejects.toThrow();

		const next = quotes(["PAYMENT", "SUBSCRIPTION"]);
		const migration = await plan(next);
		expect(ddl(migration).map((entry) => entry.sql)).toEqual([
			`alter table "quotes" drop constraint "quotes_mode_check";`,
			expect.stringMatching(
				/^alter table "quotes" add constraint "quotes_mode_check" check/,
			),
		]);
		expect(migration.refusals).toEqual([]);

		await apply(migration);
		await db.exec(`insert into quotes (mode) values ('SUBSCRIPTION')`);
		expect(ddl(await plan(next))).toEqual([]);
	});

	it("drops a check the schema no longer declares", async () => {
		await create(quotes(["PAYMENT"]));
		await db.exec(`insert into quotes (mode) values ('PAYMENT')`);

		const next = quotes(null);
		const migration = await plan(next);
		expect(ddl(migration).map((entry) => entry.sql)).toEqual([
			`alter table "quotes" drop constraint "quotes_mode_check";`,
		]);
		expect(migration.refusals).toEqual([]);

		await apply(migration);
		await db.exec(`insert into quotes (mode) values ('SUBSCRIPTION')`);
		expect(ddl(await plan(next))).toEqual([]);
	});

	it("leaves an unchanged check alone", async () => {
		const target = quotes(["PAYMENT", "SUBSCRIPTION"]);
		await create(target);
		expect(ddl(await plan(target))).toEqual([]);
	});
});

describe("replacing changed check constraints on MySQL", () => {
	const live = (clause: string | null, extra = true): LiveSchema => ({
		dialect: "mysql",
		schema: "billing",
		tables: [
			{
				name: "quotes",
				columns: [
					{ name: "id", type: "bigint", nullable: false, default: null },
					{ name: "mode", type: "varchar(16)", nullable: false, default: null },
				],
				indexes: [],
				constraints: [
					...(clause === null
						? []
						: [
								{
									name: "quotes_mode_check",
									kind: "check" as const,
									definition: clause,
									foreignKey: null,
								},
							]),
					...(extra
						? [
								{
									name: "PRIMARY",
									kind: "primary-key" as const,
									definition: null,
									foreignKey: null,
								},
							]
						: []),
				],
				triggers: [],
			},
		],
		enums: [],
		owners: { quotes: "app" },
	});

	const mysqlPlan = (target: SchemaInput, schema: LiveSchema) =>
		diffSchema({ schema: target, live: schema, dialect: "mysql" })
			.statements.map((entry) => entry.sql)
			.filter((sql) => sql.includes("quotes_mode_check"));

	it("drops and re-adds a check whose allowed values changed", () => {
		const statements = mysqlPlan(
			quotes(["PAYMENT", "SUBSCRIPTION"]),
			live("(`mode` = _utf8mb4\\'PAYMENT\\')"),
		);
		expect(statements).toEqual([
			"alter table `quotes` drop check `quotes_mode_check`;",
			expect.stringMatching(
				/^alter table `quotes` add constraint `quotes_mode_check` check/,
			),
		]);
	});

	it("leaves a check that the catalog spells differently but means the same", () => {
		expect(
			mysqlPlan(
				quotes(["PAYMENT", "SUBSCRIPTION"]),
				live("(`mode` in (_utf8mb4\\'PAYMENT\\',_utf8mb4\\'SUBSCRIPTION\\'))"),
			),
		).toEqual([]);
	});

	it("drops a check the schema no longer declares", () => {
		expect(
			mysqlPlan(quotes(null), live("(`mode` = _utf8mb4\\'PAYMENT\\')")),
		).toEqual(["alter table `quotes` drop check `quotes_mode_check`;"]);
	});
});
