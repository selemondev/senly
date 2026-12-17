// The solver refuses unknown classes instead of guessing; live oracle tests verify the witnesses on both targets.
import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type { SqlValue, Statement } from "@/harness/write-sequences";
import { planWriteSequences } from "@/harness/write-sequences";

type Kind = "like" | "matches";

const isString = (value: SqlValue | undefined): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const expectInsertStringValue = (
	attack: Statement | undefined,
	columnName: string,
): string => {
	expect(attack?.kind).toBe("insert");
	if (attack?.kind !== "insert") {
		throw new Error("expected insert attack statement");
	}
	const value = attack.values[columnName];
	if (!isString(value)) {
		throw new Error(`expected string witness value for ${columnName}`);
	}
	return value;
};

const checkFor = (
	kind: Kind,
	pattern: string,
): ReturnType<typeof planWriteSequences> => {
	const t = defineTable(
		"t",
		{ id: column.id(), name: column.string("name", { length: 32 }) },
		(table) => [
			check(
				"c",
				kind === "like"
					? table.name.like(pattern)
					: table.name.matches(pattern),
			),
		],
	);
	return planWriteSequences(buildSchema({ tables: { t } }));
};

describe("pattern-with-witness", () => {
	it("solves a literal-prefix LIKE with a digit-led witness (portable across collations)", () => {
		const plan = checkFor("like", "A%");
		const direct = plan.sequences.find((s) => s.id.endsWith("/direct"));
		expect(direct, "the check must now be attackable").toBeDefined();
		const value = expectInsertStringValue(direct?.attack, "name");
		// A digit is caseless, so MySQL's case-insensitive LIKE can't match it to the leading 'A'.
		expect(value).toMatch(/^[0-9]/);
		expect(value.toUpperCase().startsWith("A")).toBe(false);
	});

	it("solves an anchored literal-prefix regex", () => {
		const plan = checkFor("matches", "^\\+254");
		const direct = plan.sequences.find((s) => s.id.endsWith("/direct"));
		expect(direct).toBeDefined();
		const value = expectInsertStringValue(direct?.attack, "name");
		expect(value.startsWith("+254")).toBe(false);
	});

	it("solves an anchored class run with a punctuation witness", () => {
		const plan = checkFor("matches", "^[A-Z]{3}$");
		const direct = plan.sequences.find((s) => s.id.endsWith("/direct"));
		expect(expectInsertStringValue(direct?.attack, "name")).toBe("!");
	});

	it("REFUSES a leading-wildcard LIKE — no portable witness exists, so it stays unattackable", () => {
		const plan = checkFor("like", "%A%");
		expect(plan.sequences.some((s) => s.target.object === "c")).toBe(false);
		expect(
			plan.unattackable.some((u) => u.reason.includes("outside the solver")),
		).toBe(true);
	});

	it("refuses a regex outside the portable compiler subset", () => {
		expect(() => checkFor("matches", "[ab]c")).toThrow(
			"unportable_regex_pattern",
		);
	});
});
