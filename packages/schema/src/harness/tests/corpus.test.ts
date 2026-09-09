/**
 * Replay every committed regression input. An entry records observed behavior,
 * so a change can represent either a regression or an intentional fix.
 *
 * If behavior changes intentionally, update the expectation and tracking
 * metadata together. Never change an expectation only to make the test pass.
 */
import { describe, expect, it } from "vitest";

import { loadCorpus, replay } from "@/harness/corpus";
import { KNOWN_FINDINGS } from "@/harness/invariants";

const corpus = loadCorpus();

describe("regression corpus", () => {
	it("is not empty", () => {
		expect(corpus.length).toBeGreaterThan(0);
	});

	it("has unique ids", () => {
		const ids = corpus.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("covers every invariant the harness knows to be open", () => {
		// An open finding with no corpus entry is a finding that can silently stop
		// reproducing. The two exceptions are inputs a `SchemaSpec` cannot express:
		// `REF-009` needs a hand-built `TableIR` whose guard names a column that is
		// not on the table, and `UNQ-008` needs two foreign keys whose derived
		// MySQL trigger names collide only after truncation. Both are covered by
		// `exploits.test.ts` instead, and are named here so the gap is explicit
		// rather than accidental.
		const notSpecExpressible = new Set(["REF-009", "UNQ-008", "CYC-003"]);
		const covered = new Set(
			corpus.flatMap((entry) =>
				entry.expectations.flatMap((expectation) =>
					expectation.kind === "violates" ? expectation.invariants : [],
				),
			),
		);
		const missing = Object.keys(KNOWN_FINDINGS).filter(
			(id) => !covered.has(id) && !notSpecExpressible.has(id),
		);
		expect(
			missing,
			`open findings with no corpus entry: ${missing.join(", ")}`,
		).toEqual([]);
	});

	it.each(corpus.map((entry) => [entry.id, entry] as const))(
		"%s still reproduces",
		(_id, entry) => {
			const failures = replay(entry);
			const detail = failures
				.map(
					(failure) =>
						`  ${failure.expectation.kind}: ${failure.actual}\n    (${entry.note})`,
				)
				.join("\n");
			expect(
				detail,
				`corpus entry "${entry.id}" (${entry.finding}) no longer behaves as recorded:\n${detail}\n\nReview the behavior change. Update its expectation and tracking metadata only when the change is intentional.`,
			).toBe("");
		},
	);
});
