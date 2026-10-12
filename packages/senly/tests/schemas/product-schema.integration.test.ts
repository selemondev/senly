import assert from "node:assert/strict";

import type { SchemaIR } from "@senly/schema/engine";
import {
	generateSQL,
	generateTriggers,
	REGISTRY_TABLE,
} from "@senly/schema/engine";
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
	compileSenlySchemaAtVersion,
	resolveSenlyTablesAtVersion,
	TABLE_VERSION_LAYERS,
} from "@/core/schema-registry";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const PRODUCT_VERSION = TABLE_VERSION_LAYERS.map(
	(layer) => layer.manifest.version,
)
	.sort()
	.at(-1)!;

const skipLive = integrationUnavailableReason();
const skipMysqlLive = mysqlUnavailableReason();

const compileProductSchema = (): SchemaIR =>
	compileSenlySchemaAtVersion(PRODUCT_VERSION);

describe(`real product schema — ${PRODUCT_VERSION} (50 tables)`, () => {
	it("resolves all 50 tables and compiles with zero error issues", () => {
		const resolved = resolveSenlyTablesAtVersion(PRODUCT_VERSION);
		assert.equal(Object.keys(resolved.tables).length, 50);

		const ir = compileProductSchema();
		const errors = ir.issues.filter((issue) => issue.level === "error");
		assert.deepEqual(errors, []);
	});

	it("generates DDL for both PostgreSQL and MySQL without an unrenderable declaration", () => {
		const schema = compileProductSchema();
		for (const dialect of ["postgres", "mysql"] as const) {
			const sql = generateSQL({ dialect, schema }).sql.join("\n");
			assert.ok(sql.length > 0, `${dialect} DDL was empty`);

			// A render with no table definitions means a table was silently dropped.
			for (const table of schema.tables) {
				assert.ok(
					sql.includes(table.name),
					`${dialect} missing table ${table.name}`,
				);
			}
		}
	});

	const describePostgres = skipLive ? describe.skip : describe;
	describePostgres("live: applies cleanly to real PostgreSQL", () => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 30_000);

		// Contended runs measured 7.2s against the 5s default. The bound matches the
		// container-boot hook; a broken DDL still fails the table-set assertion.
		it("applies the product DDL + trigger layer and reports exactly the 50 tables", async () => {
			const schema = compileProductSchema();
			await kit.pool.query("drop schema public cascade; create schema public");
			const ddl = generateSQL({ dialect: "postgres", schema }).sql.join("\n");
			const triggers = generateTriggers({
				dialect: "postgres",
				schema,
			}).sql.join("\n");
			await kit.pool.query(ddl);
			await kit.pool.query(triggers);

			const { rows } = await kit.pool.query(
				`select table_name
           from information_schema.tables
          where table_schema = current_schema()
            and table_type = 'BASE TABLE'
          order by table_name`,
			);
			const actual = (rows as { table_name: string }[]).map(
				(row) => row.table_name,
			);
			const expected = [
				...schema.tables.map((t) => t.name),
				REGISTRY_TABLE,
			].sort();
			assert.deepEqual(actual, expected);
		}, 120_000);
	});

	// First mysql boot exceeds bun's 5s hook timer, so the container starts inside the test, where the timeout applies.
	const describeMysql = skipMysqlLive ? describe.skip : describe;
	describeMysql("live: applies cleanly to real MySQL", () => {
		let kit: MySQLHarness | undefined;

		afterAll(async () => {
			await kit?.teardown();
		}, 30_000);

		it("applies the product DDL + trigger layer and reports exactly the 50 tables", async () => {
			kit = await createMySQLHarness();
			const schema = compileProductSchema();
			const ddl = generateSQL({ dialect: "mysql", schema }).sql;
			const triggers = generateTriggers({
				dialect: "mysql",
				schema,
			}).sql;
			await kit.apply(ddl);
			await kit.apply(triggers);

			const [rows] = await kit.connection.query<
				(RowDataPacket & { table_name: string })[]
			>(
				`select table_name as table_name
           from information_schema.tables
          where table_schema = database()
            and table_type = 'BASE TABLE'
            and table_name not like 'senly_truncate_%'
          order by table_name`,
			);
			const actual = rows.map((row) => row.table_name);
			const expected = [
				...schema.tables.map((t) => t.name),
				REGISTRY_TABLE,
			].sort();
			assert.deepEqual(actual, expected);
			// Above the harness's 180s READY_TIMEOUT_MS so its `did not become ready` error,
			// which carries the driver error, fires before vitest's timer.
		}, 240_000);
	});
});
