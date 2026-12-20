import { setDefaultTimeout } from "bun:test";

import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";

import { column } from "@/builder/column";
import { definePlugin } from "@/builder/plugin";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { generateSQL } from "@/engine/generators/sql";
import type { Dialect, TableIR } from "@/engine/ir";
import { ownerKey, REGISTRY_TABLE, registrySQL } from "@/engine/registry";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { startMysql } from "@/harness/oracle/mysql";

const billing = definePlugin({
	name: "billing",
	tables: () => ({
		invoices: defineTable("invoices", {
			id: column.id(),
			amount: column.integer("amount").notNull(),
		}),
	}),
});

const tables = {
	customers: defineTable("customers", {
		id: column.id(),
		email: column.string("email", { length: 255 }).notNull(),
	}),
	accounts: defineTable("accounts", { id: column.id() }),
};

const schema = buildSchema({ tables, plugins: [billing] });

const declaredRows = [
	{ table_name: "accounts", owner: "app" },
	{ table_name: "customers", owner: "app" },
	{ table_name: "invoices", owner: "plugin:billing" },
];

const withOwner = (table: TableIR, owner: TableIR["owner"]): TableIR => ({
	...table,
	owner,
});

describe("ownerKey", () => {
	it("keys app and plugin owners and skips orphaned and external ones", () => {
		expect(ownerKey(undefined)).toBe("app");
		expect(ownerKey({ kind: "app" })).toBe("app");
		expect(ownerKey({ kind: "plugin", name: "billing" })).toBe(
			"plugin:billing",
		);
		expect(ownerKey({ kind: "orphaned_plugin", name: "billing" })).toBeNull();
		expect(ownerKey({ kind: "external", name: "auth" })).toBeNull();
	});
});

describe("registrySQL", () => {
	it.each<Dialect>(["postgres", "mysql"])(
		"writes one %s upsert per owned table in declaration order",
		(dialect) => {
			const [first, second] = schema.tables;
			const [create, ...upserts] = registrySQL(dialect, [
				...schema.tables,
				withOwner(first!, { kind: "external", name: "auth" }),
				withOwner(second!, { kind: "orphaned_plugin", name: "old" }),
			]);
			expect(create).toContain("create table if not exists");
			expect(
				upserts.map((sql) => /values \('([a-z_]+)'/.exec(sql)?.[1]),
			).toEqual(schema.tables.map((table) => table.name));
		},
	);

	it("only creates the registry when nothing is owned", () => {
		expect(registrySQL("postgres", [])).toHaveLength(1);
	});

	it("ends generateSQL output", () => {
		for (const dialect of ["postgres", "mysql"] as const) {
			const { sql } = generateSQL({ dialect, schema });
			const registry = registrySQL(dialect, schema.tables);
			expect(sql.slice(-registry.length)).toEqual(registry);
		}
	});
});

describe("registry on PostgreSQL", () => {
	let db: PGlite;

	beforeEach(async () => {
		db = new PGlite();
		await db.waitReady;
	});

	afterEach(async () => {
		await db?.close();
	});

	const rows = async () =>
		(
			await db.query<{ table_name: string; owner: string }>(
				`select table_name, owner from ${REGISTRY_TABLE} order by table_name`,
			)
		).rows;

	it("records every declared table and a second run changes nothing", async () => {
		for (const sql of generateSQL({ dialect: "postgres", schema }).sql) {
			await db.exec(sql);
		}
		expect(await rows()).toEqual(declaredRows);

		const [create, ...upserts] = registrySQL("postgres", schema.tables);
		await db.exec(create!);
		for (const upsert of upserts) {
			expect((await db.query(upsert)).affectedRows).toBe(0);
		}
		expect(await rows()).toEqual(declaredRows);
	});

	it("backfills a database without a registry and updates a changed owner", async () => {
		await db.exec("create table accounts (id bigint primary key);");
		for (const sql of registrySQL("postgres", [
			withOwner(schema.tables[0]!, { kind: "plugin", name: "crm" }),
		])) {
			await db.exec(sql);
		}
		for (const sql of registrySQL("postgres", schema.tables)) {
			await db.exec(sql);
		}
		expect(await rows()).toEqual(declaredRows);
	});
});

const skip = oracleUnavailableReason();

describe.skipIf(skip !== undefined)("registry on MySQL", () => {
	setDefaultTimeout(60_000);
	let mysql: MysqlOracle;

	beforeAll(async () => {
		mysql = await startMysql();
	}, 300_000);

	beforeEach(async () => {
		await mysql.reset();
	});

	afterAll(async () => {
		await mysql?.teardown();
	});

	const run = async (statements: readonly string[]) => {
		for (const sql of statements) await mysql.connection.query(sql);
	};

	const rows = async () =>
		(
			await mysql.connection.query(
				`select table_name, owner from ${REGISTRY_TABLE} order by table_name`,
			)
		)[0];

	it("records every declared table and a second run changes nothing", async () => {
		await run(generateSQL({ dialect: "mysql", schema }).sql);
		expect(await rows()).toEqual(declaredRows);

		await run(registrySQL("mysql", schema.tables));
		expect(await rows()).toEqual(declaredRows);
	});

	it("backfills a database without a registry and updates a changed owner", async () => {
		await run(
			registrySQL("mysql", [
				withOwner(schema.tables[0]!, { kind: "plugin", name: "crm" }),
			]),
		);
		await run(registrySQL("mysql", schema.tables));
		expect(await rows()).toEqual(declaredRows);
	});
});
