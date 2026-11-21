import { describe, expect, it } from "vitest";

import {
	narrowsPredicate,
	predicateTerms,
	samePredicate,
} from "@/engine/diff/predicates";

const postgres = (live: string, expected: string): void => {
	expect(predicateTerms("postgres", live, true)).toEqual(
		predicateTerms("postgres", expected, false),
	);
};

const mysql = (live: string, expected: string): void => {
	expect(predicateTerms("mysql", live, true)).toEqual(
		predicateTerms("mysql", expected, false),
	);
};

describe("predicateTerms", () => {
	it("reads an absent predicate as no terms", () => {
		expect(predicateTerms("postgres", undefined, true)).toEqual([]);
		expect(predicateTerms("postgres", null, true)).toEqual([]);
		expect(predicateTerms("mysql", "  ", true)).toEqual([]);
	});

	it("matches PostgreSQL's catalog spelling to the generated one", () => {
		postgres("(number IS NOT NULL)", '"number" is not null');
		postgres(
			"((b IS NOT NULL) AND (p IS NOT NULL) AND (s <> 'VOID'::st) AND (k IS NULL))",
			`("b" is not null) AND ("p" is not null) AND ("s" != 'VOID') AND ("k" is null)`,
		);
		postgres("(d = false)", '"d" = false');
		postgres("(s = ANY (ARRAY['A'::st, 'B'::st]))", `"s" in ('A', 'B')`);
		postgres("(s = 'A'::st)", `"s" in ('A')`);
		postgres("(s <> ALL (ARRAY['A'::st, 'B'::st]))", `"s" not in ('A', 'B')`);
		postgres(
			"((b = 5) AND ((k)::text = 'it''s'::text))",
			`("b" = 5) AND ("k" = 'it''s')`,
		);
		postgres("(b = ANY (ARRAY[(1)::bigint, (2)::bigint]))", '"b" in (1, 2)');
		postgres(
			"((k)::text ~~ like_escape('a%b'::text, '!'::text))",
			`"k" like 'a%b' escape '!'`,
		);
		postgres("((k)::text ~~ 'a%'::text)", `"k" like 'a%'`);
		postgres("((k)::text ~ '^a'::text)", `"k" ~ '^a'`);
		postgres(
			"(((d = true) AND (NOT (b > 1))) OR (k IS NULL))",
			`(("d" = true) AND not ("b" > 1)) OR ("k" is null)`,
		);
	});

	it("matches MySQL's generated-column spelling to the generated one", () => {
		mysql(
			"((`n` is not null) and (`s` <> _utf8mb4\\'VOID\\') and (`s` in (_utf8mb4\\'A\\',_utf8mb4\\'B\\')) and (`d` = false) and (`s` like _utf8mb4\\'a%b\\' escape _utf8mb4\\'!\\') and regexp_like(`s`,_utf8mb4\\'q\\') and (`b` in (1,2)))",
			`(\`n\` is not null) AND (\`s\` != 'VOID') AND (\`s\` in ('A', 'B')) AND (\`d\` = false) AND (\`s\` like 'a%b' escape '!') AND (\`s\` regexp 'q') AND (\`b\` in (1, 2))`,
		);
	});

	it("reads a case-sensitive class-run regex back as the generated one on both engines", () => {
		postgres(
			"((currency)::text ~ '^[A-Z]{3}$'::text)",
			`"currency" ~ '^[A-Z]{3}$'`,
		);
		mysql(
			"regexp_like(`currency`,_utf8mb4\\'^[A-Z]{3}(?!(?s:.))\\',_utf8mb4\\'c\\')",
			"regexp_like(`currency`, '^[A-Z]{3}(?!(?s:.))', 'c')",
		);
		expect(
			samePredicate(
				predicateTerms(
					"mysql",
					"regexp_like(`currency`,_utf8mb4\\'^[A-Z]{3}(?!(?s:.))\\',_utf8mb4\\'i\\')",
					true,
				),
				predicateTerms(
					"mysql",
					"regexp_like(`currency`, '^[A-Z]{3}(?!(?s:.))', 'c')",
					false,
				),
			),
		).toBe(false);
	});

	it("ignores the order and nesting of AND terms", () => {
		postgres(
			"((a IS NULL) AND ((b IS NULL) AND (c IS NULL)))",
			`"c" is null and "a" is null and "b" is null`,
		);
	});

	it("tells different predicates apart", () => {
		const live = predicateTerms("postgres", "(s = 'A'::st)", true);
		expect(
			samePredicate(live, predicateTerms("postgres", `"s" = 'B'`, false)),
		).toBe(false);
		expect(
			samePredicate(live, predicateTerms("postgres", `"s" <> 'A'`, false)),
		).toBe(false);
		expect(samePredicate(live, [])).toBe(false);
		expect(
			samePredicate(
				predicateTerms("postgres", `("a" is null) or ("b" is null)`, false),
				predicateTerms("postgres", `("a" is null) and ("b" is null)`, false),
			),
		).toBe(false);
	});

	it("falls back to a stripped comparison for text it cannot parse", () => {
		const terms = predicateTerms("postgres", "(a @@ b)", true);
		expect(terms).toHaveLength(1);
		expect(
			samePredicate(terms, predicateTerms("postgres", "( A @@ B )", false)),
		).toBe(true);
	});
});

describe("narrowsPredicate", () => {
	const terms = (text: string | undefined) =>
		predicateTerms("postgres", text, false);

	it("holds when the expected predicate keeps every live term", () => {
		expect(narrowsPredicate([], terms(`"a" is not null`))).toBe(true);
		expect(
			narrowsPredicate(
				terms(`"a" is not null`),
				terms(`("a" is not null) and ("b" is null)`),
			),
		).toBe(true);
	});

	it("fails when the expected predicate drops or swaps a live term", () => {
		expect(narrowsPredicate(terms(`"a" is not null`), [])).toBe(false);
		expect(
			narrowsPredicate(terms(`"a" is not null`), terms(`"b" is null`)),
		).toBe(false);
	});
});
