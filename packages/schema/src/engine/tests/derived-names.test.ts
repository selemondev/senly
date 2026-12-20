import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { freezeWhen } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { SchemaError } from "@/engine/errors/schema-error";
import { guardedTableNameLimit } from "@/engine/validators/derived-names";

describe("guardedTableNameLimit", () => {
	it("returns 42 for freezeWhen() guards that include DELETE and 44 for UPDATE-only guards", () => {
		expect(
			guardedTableNameLimit({
				operations: ["update", "delete"],
				predicate: { kind: "old_column_in" },
			}),
		).toBe(42);
		expect(
			guardedTableNameLimit({
				operations: ["update"],
				predicate: { kind: "old_column_in" },
			}),
		).toBe(44);
	});

	it("matches the limit enforced by validateDerivedNames for a 43-character freezeWhen() table", () => {
		const name43 = "a".repeat(43);
		const table = defineTable(
			name43,
			{
				id: column.uuid("id").primaryKey(),
				status: column.string("status", { length: 32 }).notNull(),
			},
			(t) => ({
				frozen: freezeWhen(t.status, ["SETTLED"]),
			}),
		);

		let thrown: unknown;
		try {
			buildSchema({ tables: { [name43]: table } });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(SchemaError);
		if (thrown instanceof SchemaError) {
			const issue = thrown.issues.find(
				(entry) => entry.code === "derived_identifier_too_long",
			);
			expect(issue).toBeDefined();
			expect(issue?.message).toContain("at most 42 characters");
			expect(issue?.message).not.toContain("at most 44 characters");
		}
	});
});
