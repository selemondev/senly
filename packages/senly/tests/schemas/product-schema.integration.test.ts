/**
 * Real-product-schema smoke test.
 *
 * Drives the actual product registry — every table of the current release
 * (`@/schema/registry`) — through the canonical `@senly/schema` engine
 * and, when Docker is available, onto real PostgreSQL and MySQL servers:
 *
 *   1. the registry compiles to a schema the engine validates with zero
 *      error-level issues;
 *   2. DDL generation succeeds for BOTH dialects (an unrenderable declaration
 *      anywhere in the product schema is a failure);
 *   3. live: each target accepts its generated DDL and mutation-guard trigger
 *      layer, then reports exactly the 48 product tables.
 *
 * Unlike the harness fixtures, this is not a *property* — it is the one
 * schema the company ships. If it does not hold, nothing else matters.
 */
import assert from "node:assert/strict";

import type { SchemaIR } from "@senly/schema/engine";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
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

describe(`real product schema — ${PRODUCT_VERSION} (49 tables)`, () => {
	it("resolves all 49 tables and compiles with zero error issues", () => {
		const resolved = resolveSenlyTablesAtVersion(PRODUCT_VERSION);
		assert.equal(Object.keys(resolved.tables).length, 49);

		const ir = compileProductSchema();
		const errors = ir.issues.filter((issue) => issue.level === "error");
		assert.deepEqual(errors, []);
	});

	it("generates DDL for both PostgreSQL and MySQL without an unrenderable declaration", () => {
		const schema = compileProductSchema();
		for (const dialect of ["postgres", "mysql"] as const) {
			const sql = generateSQL({ dialect, schema }).sql.join("\n");
			assert.ok(sql.length > 0, `${dialect} DDL was empty`);

			// A render that produced no table definitions means something was
			// silently dropped — the product schema must render every table.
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

		// Applying the 49-table DDL plus the trigger layer over a socket to
		// a container costs ~2s idle but was measured at 7.2s while other
		// Docker-gated suites ran concurrently, so the default 5s timer
		// failed 2 of 6 contended runs. Scoped to this it() so the file's
		// pure-compile cases keep the strict default. The bound matches the
		// container-boot hook above instead of hugging that worst case
		// because run-to-run spread here is already 4x and a tight bound
		// would only re-flake; a slow-down stays visible in the reporter's
		// per-test duration, and a broken DDL fails the table-set assertion
		// whatever the clock says.
		it("applies the product DDL + trigger layer and reports exactly the 49 tables", async () => {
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
			const expected = schema.tables.map((t) => t.name).sort();
			assert.deepEqual(actual, expected);
		}, 120_000);
	});

	// The harness boots a real mysql:9.7 container; first boot alone exceeds
	// bun's default 5s hook timer, so the container is created INSIDE the test
	// and the timeout rides on the it() (honored by bun), not on before().
	const describeMysql = skipMysqlLive ? describe.skip : describe;
	describeMysql("live: applies cleanly to real MySQL", () => {
		let kit: MySQLHarness | undefined;

		afterAll(async () => {
			await kit?.teardown();
		}, 30_000);

		it("applies the product DDL + trigger layer and reports exactly the 49 tables", async () => {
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
			const expected = schema.tables.map((t) => t.name).sort();
			assert.deepEqual(actual, expected);
			// 240s, not the harness's own 180s `READY_TIMEOUT_MS`: an equal
			// bound lets vitest's timer win the race it starts a few ms
			// earlier, so a slow boot surfaces as an opaque timeout and the
			// harness's `did not become ready` message — which carries the
			// driver error — can never be reported. Above it, the harness
			// stays the thing that fires, and the apply still has room:
			// worst observed is 65.7s total (13s boot, 53s apply) at load
			// 14.8 on 8 cores.
		}, 240_000);
	});
});
