import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { generateSQL } from "@/engine/generators/sql";

const constraintLine = (
	name: string,
	kind: "like" | "matches",
	pattern: string,
): string => {
	const patterns = defineTable(
		"patterns",
		{ id: column.id(), value: column.string("value", { length: 64 }) },
		(table) => [
			check(
				name,
				kind === "like"
					? table.value.like(pattern)
					: table.value.matches(pattern),
			),
		],
	);
	const { sql } = generateSQL({
		dialect: "postgres",
		schema: buildSchema({ tables: { patterns } }),
	});
	const line = sql
		.join("\n")
		.split("\n")
		.find((candidate) => candidate.includes(`"${name}"`));
	if (line === undefined) {
		throw new Error(`constraint ${name} is missing from the generated DDL`);
	}
	return line.trim();
};

describe("pattern predicate emission", () => {
	it("emits a trailing-wildcard LIKE pattern verbatim, with no ESCAPE clause", () => {
		const line = constraintLine("url_format", "like", "https://%");
		// With nothing escaped, there is no escape character to declare.
		expect(line).toBe(
			`constraint "url_format" check ("value" like 'https://%')`,
		);
		expect(line).not.toContain("escape");
	});

	it("quote-escapes a LIKE pattern containing a single quote", () => {
		const line = constraintLine("quoted", "like", "o'brien%");
		expect(line).toBe(`constraint "quoted" check ("value" like 'o''brien%')`);
	});

	it("lowers an end-anchored regex to a suffix LIKE with the underscore escaped", () => {
		const line = constraintLine("clearing", "matches", "_CLEARING$");
		expect(line).toBe(
			`constraint "clearing" check ("value" like '%!_CLEARING' escape '!')`,
		);
	});

	it("lowers a start- and end-anchored regex to an exact-match LIKE", () => {
		const line = constraintLine("exact", "matches", "^a_b$");
		expect(line).toBe(
			`constraint "exact" check ("value" like 'a!_b' escape '!')`,
		);
	});

	it("keeps an escaped trailing dollar as a literal substring", () => {
		const line = constraintLine("dollar", "matches", "cost\\$");
		expect(line).toBe(
			`constraint "dollar" check ("value" like '%cost$%' escape '!')`,
		);
	});

	it("still escapes the literal a portable regex lowers to (matches is unchanged)", () => {
		const line = constraintLine("code_prefix", "matches", "^100%_off");
		// Regex `%` and `_` match themselves, so they are escaped; the start anchor becomes a prefix LIKE.
		expect(line).toBe(
			`constraint "code_prefix" check ("value" like '100!%!_off%' escape '!')`,
		);
	});
});
