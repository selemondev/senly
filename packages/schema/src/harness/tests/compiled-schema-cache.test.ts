import { describe, expect, it } from "vitest";

import { column, defineTable } from "@/builder/index";
import { buildSchema, toSchemaIR } from "@/engine/compiler";
import type { ExpressionIR, SchemaIR, TableIR } from "@/engine/ir";

const compiledSchema = () => {
	const entries = defineTable("entries", {
		id: column.id(),
		label: column.string("label", { length: 80 }).notNull(),
	});
	return buildSchema({ tables: { entries } });
};

interface ForgedRawExpression {
	kind: string;
	sql?: string;
}

describe("compiled schema trust cache", () => {
	it("reuses the exact compiler output", () => {
		const schema = compiledSchema();
		expect(toSchemaIR(schema)).toBe(schema);
	});

	it("does not trust a frozen hand-built schema", () => {
		const id = column.id().$ir();
		const rawExpression: ForgedRawExpression = Object.freeze({
			kind: "raw",
			sql: "1=1",
		});
		// SAFETY: intentionally constructs a forged `raw` expression node to verify runtime rejection.
		const forgedExpression = rawExpression as ExpressionIR;
		const table: TableIR = {
			kind: "table",
			name: "forged",
			columns: Object.freeze({ id }),
			indexes: [],
			uniques: [],
			foreignKeys: [],
			checks: [
				Object.freeze({
					kind: "check" as const,
					name: "forged_check",
					expression: forgedExpression,
				}),
			],
		};
		Object.freeze(table.indexes);
		Object.freeze(table.uniques);
		Object.freeze(table.foreignKeys);
		Object.freeze(table.checks);
		Object.freeze(table);
		const schema: SchemaIR = {
			kind: "schema",
			tables: [table],
			issues: [],
		};
		Object.freeze(schema.tables);
		Object.freeze(schema.issues);
		Object.freeze(schema);

		expect(() => toSchemaIR(schema)).toThrow(/unsupported_raw_expression/);
	});
});
