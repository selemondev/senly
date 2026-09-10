/**
 * How the SQL generator lowers the two pattern predicates. `like` carries an
 * author-written LIKE pattern and must reach SQL unchanged; `matches` carries a
 * regex whose literal part is lowered into a LIKE pattern and therefore must be
 * escaped. Asserted through `generateSQL`, the artifact-producing entry point.
 */
import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { generateSQL } from "@/engine/generators/sql";

/** The generated DDL line carrying the named pattern constraint, trimmed. */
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
		// The pattern IS the predicate: a wildcard stays a wildcard, and with
		// nothing escaped there is no escape character to declare.
		expect(line).toBe(
			`constraint "url_format" check ("value" like 'https://%')`,
		);
		expect(line).not.toContain("escape");
	});

	it("quote-escapes a LIKE pattern containing a single quote", () => {
		const line = constraintLine("quoted", "like", "o'brien%");
		expect(line).toBe(`constraint "quoted" check ("value" like 'o''brien%')`);
	});

	it("still escapes the literal a portable regex lowers to (matches is unchanged)", () => {
		const line = constraintLine("code_prefix", "matches", "^100%_off");
		// `%` and `_` here came from a regex literal, where they match themselves,
		// so they must be neutralised; the start anchor becomes a prefix LIKE.
		expect(line).toBe(
			`constraint "code_prefix" check ("value" like '100!%!_off%' escape '!')`,
		);
	});
});
