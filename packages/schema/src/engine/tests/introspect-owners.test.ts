import { setDefaultTimeout } from "bun:test";

import { PGlite } from "@electric-sql/pglite";
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { definePlugin } from "@/builder/plugin";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type { QueryFn } from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";
import type { Dialect } from "@/engine/ir";
import { REGISTRY_TABLE, registrySQL } from "@/engine/registry";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { startMysql } from "@/harness/oracle/mysql";

const schema = buildSchema({
	tables: {
		customers: defineTable("customers", { id: column.id() }),
	},
	plugins: [
		definePlugin({
			name: "billing",
			tables: () => ({
				invoices: defineTable("invoices", { id: column.id() }),
			}),
		}),
	],
});

const suite = (dialect: Dialect, connect: () => QueryFn) => {
	const live = () => introspect({ dialect, query: connect() });

	const createTables = async () => {
		for (const name of ["customers", "invoices"]) {
			await connect()(`create table ${name} (id bigint primary key)`);
		}
	};

	const createRegistry = async () => {
		for (const sql of registrySQL(dialect, schema.tables)) {
			await connect()(sql);
		}
	};

	it("leaves owners absent when the registry does not exist", async () => {
		await createTables();

		const result = await live();

		expect("owners" in result).toBe(false);
		expect(result.tables.map((table) => table.name).sort()).toEqual([
			"customers",
			"invoices",
		]);
	});

	it("reads each declared table's owner key from the registry", async () => {
		await createTables();
		await createRegistry();

		const result = await live();

		expect(result.owners).toEqual({
			customers: "app",
			invoices: "plugin:billing",
		});
	});

	it("never lists the registry among the tables", async () => {
		await createTables();
		await createRegistry();

		const result = await live();

		expect(result.tables.map((table) => table.name).sort()).toEqual([
			"customers",
			"invoices",
		]);
		expect(result.tables.map((table) => table.name)).not.toContain(
			REGISTRY_TABLE,
		);
	});

	it("keeps rows for tables the database no longer has", async () => {
		await createTables();
		await createRegistry();
		await connect()(
			`insert into ${REGISTRY_TABLE} (table_name, owner) values ('legacy_invoices', 'plugin:billing')`,
		);

		const result = await live();

		expect(result.owners).toEqual({
			customers: "app",
			invoices: "plugin:billing",
			legacy_invoices: "plugin:billing",
		});
	});

	it("reports an empty registry as an empty owner map", async () => {
		await createTables();
		for (const sql of registrySQL(dialect, [])) await connect()(sql);

		const result = await live();

		expect(result.owners).toEqual({});
		expect(result.tables.map((table) => table.name).sort()).toEqual([
			"customers",
			"invoices",
		]);
	});
};

describe("introspect reads the table registry on PostgreSQL", () => {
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

	suite("postgres", () => query);
});

const skip = oracleUnavailableReason();

describe.skipIf(skip !== undefined)(
	"introspect reads the table registry on MySQL",
	() => {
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

		const query: QueryFn = async (sql, params) => {
			const [rows] = await mysql.connection.query(sql, params);
			// SAFETY: a select returns an array of row objects; DDL returns a result header instead.
			return {
				rows: Array.isArray(rows) ? (rows as RowDataPacket[]) : [],
			};
		};

		suite("mysql", () => query);
	},
);
