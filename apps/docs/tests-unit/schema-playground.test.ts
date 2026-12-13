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
import { z } from "zod";

import type { EngineResponse } from "../src/components/schema/playground/protocol";
import { renderOutput } from "../src/components/schema/playground/render-output";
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
const tableSchema = z.object({ kind: z.literal("table") });
const isTable = (value: unknown): value is TableBuilder =>
	tableSchema.safeParse(value).success;

const importTables = async (
	source: string,
): Promise<Record<string, TableBuilder>> => {
	sequence += 1;
	const file = join(scratch, `schema-${sequence}.ts`);
	writeFileSync(file, source.replaceAll("@senlys/schema", "@senly/schema"));
	const exportsList = Object.entries(await import(file)).sort(
		([a], [b]) =>
			source.indexOf(`export const ${a} `) -
			source.indexOf(`export const ${b} `),
	);
	const tables: Record<string, TableBuilder> = {};
	for (const [key, value] of exportsList) {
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
	const onTables = <T extends { kind: string }>(statements: readonly T[]) =>
		statements.filter((statement) => statement.kind !== "registry");

	it("adds a nullable column the migration adds", () => {
		const { response } = run("add-column");
		expect(response.migration.statements.at(-1)?.kind).toBe("registry");
		expect(onTables(response.migration.statements)).toEqual([
			{
				sql: 'alter table "customers" add column "country" varchar(2) collate pg_catalog.ucs_basic;',
				table: "customers",
				kind: "add-column",
			},
		]);
	});

	it("shows Senly's table record as one line and one change, not its SQL", async () => {
		const { response } = run("add-column");
		const { migration } = await renderOutput(response);
		const text = migration.html.replace(/<[^>]+>/g, "");
		expect(migration.statements).toBe(2);
		expect(text).toContain("add column");
		expect(text).toContain("-- Record Senly's tables in senly_tables");
		expect(text).not.toContain("insert into");
		expect(text).not.toContain("create table");
	});

	it("adds a different column each time", () => {
		const once = run("add-column").edited;
		const { response } = run("add-column", once);
		expect(
			onTables(response.migration.statements).map((statement) => statement.sql),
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
		expect(onTables(response.migration.statements)).toEqual([
			{
				sql: 'create index "invoices_subscription_id_idx" on "invoices" ("subscription_id");',
				table: "invoices",
				kind: "add-index",
			},
		]);
	});

	it("renames a table into the rename refusal, and back", () => {
		const { edited, response } = run("rename-table");
		expect(edited).toContain('defineTable(\n\t"bills",');
		expect(edited).not.toContain('"invoices_');
		expect(response.migration.statements).toEqual([]);
		expect(response.migration.refusals).toEqual([
			{
				table: "bills",
				reason: expect.stringContaining(
					'ALTER TABLE "invoices" RENAME TO "bills"',
				),
			},
		]);
		expect(run("rename-table", edited).edited).toBe(STARTER_SOURCE);
	});
});

const v8Column = (column: number) =>
	process.versions.bun === undefined ? { column } : {};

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
			...v8Column(7),
		});
	});

	it("reports a runtime error with the identifiers and position the file uses", () => {
		const source = STARTER_SOURCE.replace(
			'name: column.string("name", { length: 120 }),',
			'name: column.nope("name"),',
		);
		const error = failed(runSchema(source));
		const line = source.split("\n").findIndex((text) => text.includes("nope"));
		expect(error.kind).toBe("runtime");
		expect(error.message).toMatch(/^column\.nope is not a function/);
		expect(error.line).toBe(line + 1);
		expect(error).toMatchObject(
			v8Column(source.split("\n")[line]!.indexOf("nope") + 1),
		);
	});

	it("maps a SyntaxError from the function constructor to a syntax error at its line", () => {
		const source = `${STARTER_SOURCE}\nlet total = 1;\n\tlet total = 2;\n`;
		const error = failed(runSchema(source));
		expect(error).toMatchObject({
			kind: "syntax",
			line: source.split("\n").length - 1,
			column: 2,
		});
	});

	it("maps top-level await to a syntax error at its line", () => {
		const source = `${STARTER_SOURCE}\nawait Promise.resolve();\n`;
		const error = failed(runSchema(source));
		expect(error).toMatchObject({
			kind: "syntax",
			line: source.split("\n").length - 1,
			column: 1,
		});
	});

	it("labels a snake_case ReferenceError as a runtime error", () => {
		const source = `${STARTER_SOURCE}\ncustomer_id;\n`;
		const error = failed(runSchema(source));
		expect(error).toEqual({
			kind: "runtime",
			message: "customer_id is not defined",
			line: source.split("\n").length - 1,
			...v8Column(1),
		});
	});

	it("reads tables from export lists and a default-exported schema", () => {
		const local = STARTER_SOURCE.replaceAll("export const ", "const ");
		const names = [...STARTER_SOURCE.matchAll(/export const (\w+)/g)].map(
			(match) => match[1]!,
		);
		const expected = succeeded(runSchema(STARTER_SOURCE)).postgres;
		const listed = succeeded(
			runSchema(`${local}\nexport { ${names.join(", ")} };\n`),
		);
		expect(listed.postgres).toBe(expected);
		expect(listed.migration.upToDate).toBe(true);
		const compiled = succeeded(
			runSchema(
				`import { buildSchema } from "@senly/schema/engine";\n${local}\nexport default buildSchema({ tables: { ${names.join(", ")} } });\n`,
			),
		);
		expect(compiled.postgres).toBe(expected);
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
