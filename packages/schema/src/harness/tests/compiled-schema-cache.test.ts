import { describe, expect, it } from "vitest";

import { column, defineTable } from "@/builder/index";
import { buildSchema, toSchemaIR } from "@/engine/compiler";
import type { SchemaIR } from "@/engine/ir";

const compiledSchema = () => {
	const entries = defineTable("entries", {
		id: column.id(),
		label: column.string("label", { length: 80 }).notNull(),
	});
	return buildSchema({ tables: { entries } });
};

describe("compiled schema trust cache", () => {
	it("reuses the exact compiler output", () => {
		const schema = compiledSchema();
		expect(toSchemaIR(schema)).toBe(schema);
	});

	it("does not trust a frozen hand-built schema", () => {
		const id = column.id().$ir();
		const table = Object.freeze({
			kind: "table" as const,
			name: "forged",
			columns: Object.freeze({ id }),
			indexes: Object.freeze([]),
			uniques: Object.freeze([]),
			foreignKeys: Object.freeze([]),
			checks: Object.freeze([
				Object.freeze({
					kind: "check" as const,
					name: "forged_check",
					expression: Object.freeze({ kind: "raw" as const, sql: "1=1" }),
				}),
			]),
		});
		const schema = Object.freeze({
			kind: "schema" as const,
			tables: Object.freeze([table]),
			issues: Object.freeze([]),
		}) as unknown as SchemaIR;

		expect(() => toSchemaIR(schema)).toThrow(/unsupported_raw_expression/);
	});
});
