import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import {
	diffSchema,
	generateSQL,
	introspect,
	type LiveSchema,
	type TableBuilder,
} from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { EngineResponse } from "../src/components/schema/playground/protocol";
import { runSchema } from "../src/components/schema/playground/run-schema";
import {
	QUICK_EDITS,
	STARTER_SOURCE,
} from "../src/components/schema/playground/starter";
import starterLive from "../src/components/schema/playground/starter-live.json";

const STARTER_LIVE_PATH = fileURLToPath(
	new URL(
		"../src/components/schema/playground/starter-live.json",
		import.meta.url,
	),
);

const succeeded = (response: EngineResponse) => {
	if (!response.ok) {
		throw new Error(`runSchema failed: ${JSON.stringify(response.error)}`);
	}
	return response;
};

const failed = (response: EngineResponse) => {
	if (response.ok) throw new Error("runSchema succeeded");
	return response.error;
};

let scratch: string;
let sequence = 0;
const isTable = (value: unknown): value is TableBuilder =>
	typeof value === "object" &&
	value !== null &&
	"kind" in value &&
	value.kind === "table";

/** Imports `source` as a real module file, without the playground's transform. */
const importTables = async (
	source: string,
): Promise<Record<string, TableBuilder>> => {
	sequence += 1;
	const file = join(scratch, `schema-${sequence}.ts`);
	writeFileSync(file, source);
	// The module is written at run time, so it can only be imported dynamically.
	const module: Record<string, unknown> = await import(file);
	const tables: Record<string, TableBuilder> = {};
	for (const [key, value] of Object.entries(module)) {
		if (isTable(value)) tables[key] = value;
	}
	return tables;
};

beforeAll(() => {
	scratch = mkdtempSync(
		join(fileURLToPath(new URL(".", import.meta.url)), ".parity-"),
	);
});

afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("starter baseline", () => {
	// Set UPDATE_STARTER_LIVE=1 to rewrite starter-live.json after editing STARTER_SOURCE.
	it("matches what PostgreSQL reports once the starter DDL has run", async () => {
		const tables = await importTables(STARTER_SOURCE);
		const db = new PGlite();
		try {
			for (const statement of generateSQL({
				dialect: "postgres",
				schema: tables,
			}).sql) {
				await db.exec(statement);
			}
			const live = await introspect({
				dialect: "postgres",
				query: (sql, params) => db.query(sql, params),
			});
			if (process.env.UPDATE_STARTER_LIVE) {
				writeFileSync(
					STARTER_LIVE_PATH,
					`${JSON.stringify(live, null, "\t")}\n`,
				);
			}
			expect(live).toEqual(starterLive);
			expect(
				diffSchema({ schema: tables, live, dialect: "postgres" }).upToDate,
			).toBe(true);
		} finally {
			await db.close();
		}
	}, 30_000);

	it("leaves the starter up to date", () => {
		const response = succeeded(runSchema(STARTER_SOURCE));
		expect(response.migration).toEqual({
			statements: [],
			refusals: [],
			upToDate: true,
		});
	});
});

describe("runSchema parity", () => {
	const sources = [
		{ name: "starter", source: STARTER_SOURCE },
		...QUICK_EDITS.map((edit) => ({
			name: edit.id,
			source: edit.apply(STARTER_SOURCE),
		})),
	];

	it.each(sources)(
		"$name renders what generateSQL and diffSchema produce",
		async ({ source }) => {
			const tables = await importTables(source);
			const response = succeeded(runSchema(source, 7));
			expect(response.id).toBe(7);
			expect(response.postgres).toBe(
				generateSQL({ dialect: "postgres", schema: tables }).sql.join("\n\n"),
			);
			expect(response.mysql).toBe(
				generateSQL({ dialect: "mysql", schema: tables }).sql.join("\n\n"),
			);
			const plan = diffSchema({
				schema: tables,
				// SAFETY: the first test checks this JSON against a fresh introspection.
				live: starterLive as LiveSchema,
				dialect: "postgres",
			});
			expect(response.migration).toEqual({
				statements: plan.statements,
				refusals: plan.refusals,
				upToDate: plan.upToDate,
			});
		},
	);
});

describe("quick edits", () => {
	const run = (
		id: (typeof QUICK_EDITS)[number]["id"],
		source = STARTER_SOURCE,
	) => {
		const edit = QUICK_EDITS.find((entry) => entry.id === id)!;
		const edited = edit.apply(source);
		expect(edited).not.toBe(source);
		return { edited, response: succeeded(runSchema(edited)) };
	};

	it("adds a nullable column the migration adds", () => {
		const { response } = run("add-column");
		expect(response.migration.statements).toEqual([
			{
				sql: 'alter table "customers" add column "country" varchar(2) collate pg_catalog.ucs_basic;',
				table: "customers",
				kind: "add-column",
			},
		]);
	});

	it("adds a different column each time", () => {
		const once = run("add-column").edited;
		const { response } = run("add-column", once);
		expect(
			response.migration.statements.map((statement) => statement.sql),
		).toEqual([
			'alter table "customers" add column "country" varchar(2) collate pg_catalog.ucs_basic;',
			'alter table "customers" add column "phone" varchar(32) collate pg_catalog.ucs_basic;',
		]);
	});

	it("changes a type the migration refuses to convert", () => {
		const { response } = run("change-type");
		expect(response.migration.statements).toEqual([]);
		expect(response.migration.refusals).toEqual([
			{
				table: "invoices",
				column: "amount_due",
				reason: expect.stringContaining("Converting it can lose or reject"),
			},
		]);
	});

	it("adds an index on an unindexed column", () => {
		const { response } = run("add-index");
		expect(response.migration.statements).toEqual([
			{
				sql: 'create index "invoices_subscription_id_idx" on "invoices" ("subscription_id");',
				table: "invoices",
				kind: "add-index",
			},
		]);
	});

	it("renames a table and back", () => {
		const { edited, response } = run("rename-table");
		expect(edited).toContain('defineTable(\n\t"accounts",');
		expect(
			response.migration.statements.some(
				(statement) =>
					statement.kind === "create" && statement.table === "accounts",
			),
		).toBe(true);
		expect(run("rename-table", edited).edited).toBe(STARTER_SOURCE);
	});
});

describe("runSchema errors", () => {
	it("maps a parse error to a syntax error with its position", () => {
		const error = failed(
			runSchema(
				STARTER_SOURCE.replace(
					'"name", { length: 120 })',
					'"name", { length: 120 )',
				),
			),
		);
		expect(error.kind).toBe("syntax");
		expect(error.message).not.toMatch(/\(\d+:\d+\)$/);
		const line = STARTER_SOURCE.split("\n").findIndex((text) =>
			text.includes('"name", { length: 120 })'),
		);
		expect(error.line).toBe(line + 1);
		expect(error.column).toBe(
			STARTER_SOURCE.split("\n")[line]!.indexOf("{ length: 120 })") + 15,
		);
	});

	it("maps an engine validation error to a schema error at its table", () => {
		const source = STARTER_SOURCE.replace(
			'defineTable(\n\t"subscriptions",',
			'defineTable(\n\t"customers",',
		);
		const error = failed(runSchema(source));
		expect(error.kind).toBe("schema");
		expect(error.message).toMatch(/customers/);
		expect(error.line).toBeGreaterThan(0);
	});

	it("maps a builder check to a schema error at its line", () => {
		const source = STARTER_SOURCE.replace(
			'name: column.string("name", { length: 120 }),',
			'name: column.string("name", { length: 120 }).primaryKey().nullable(),',
		);
		const error = failed(runSchema(source));
		expect(error.kind).toBe("schema");
		expect(error.message).toMatch(/^nullable_primary_key:/);
		expect(error.line).toBe(
			source.split("\n").findIndex((text) => text.includes(".nullable()")) + 1,
		);
	});

	it("maps a thrown error to a runtime error at its line and column", () => {
		const source = `${STARTER_SOURCE}\nthrow new Error("boom");\n`;
		const error = failed(runSchema(source));
		expect(error).toEqual({
			kind: "runtime",
			message: "boom",
			line: source.split("\n").length - 1,
			column: 7,
		});
	});

	it("rejects imports other than the schema package", () => {
		const error = failed(
			runSchema(
				`import { z } from "zod";\n${STARTER_SOURCE}\nexport const shape = z;\n`,
			),
		);
		expect(error.kind).toBe("runtime");
		expect(error.message).toContain('"zod"');
		expect(error.line).toBe(1);
	});

	it("reports a file without tables", () => {
		const error = failed(runSchema("export const answer = 42;\n"));
		expect(error.kind).toBe("schema");
		expect(error.message).toContain("exports no tables");
	});
});
