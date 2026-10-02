// Entries record observed behavior; on an intentional change, update the expectation and tracking data together.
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
		// An open finding needs a corpus entry or it can silently stop reproducing; these ids can't be expressed as a spec.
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
