import { describe, expect, test } from "vitest";

import {
	ConfirmedSettleCheck,
	countSettleCheck,
	foldSettleChecks,
	type SourceCheck,
} from "@/core/payments/settle-check";

const MINUTE_MS = 60_000;

describe("foldSettleChecks", () => {
	test.each<{ checks: SourceCheck["outcome"][]; outcome: string }>([
		{ checks: ["confirmed"], outcome: "confirmed" },
		{ checks: ["confirmed", "inconclusive"], outcome: "confirmed" },
		{ checks: ["confirmed", "unavailable"], outcome: "confirmed" },
		{ checks: ["confirmed", "failed"], outcome: "failed" },
		{ checks: ["inconclusive"], outcome: "inconclusive" },
		{ checks: ["inconclusive", "unavailable"], outcome: "inconclusive" },
		{ checks: ["unavailable", "unavailable"], outcome: "unavailable" },
		{ checks: [], outcome: "unavailable" },
	])("folds $checks to $outcome", ({ checks, outcome }) => {
		const folded = foldSettleChecks(
			checks.map((check, index) => ({ source: `s${index}`, outcome: check })),
		);
		expect(folded.outcome).toBe(outcome);
		expect(folded instanceof ConfirmedSettleCheck).toBe(
			outcome === "confirmed",
		);
	});
});

describe("countSettleCheck", () => {
	const unavailable = foldSettleChecks([
		{ source: "s0", outcome: "unavailable" },
	]);
	const inconclusive = foldSettleChecks([
		{ source: "s0", outcome: "inconclusive" },
	]);

	test("alerts once when every check for 30 minutes could not run", () => {
		const first = countSettleCheck(undefined, unavailable, 0);
		const before = countSettleCheck(first.counts, unavailable, 29 * MINUTE_MS);
		const at = countSettleCheck(before.counts, unavailable, 30 * MINUTE_MS);
		const after = countSettleCheck(at.counts, unavailable, 45 * MINUTE_MS);
		expect([first.alert, before.alert, at.alert, after.alert]).toEqual([
			false,
			false,
			true,
			false,
		]);
		expect(after.counts).toEqual({
			first_checked_at: 0,
			failed_checks: 0,
			unavailable_checks: 4,
			unavailable_since: 0,
			unavailable_alerted: true,
		});
	});

	test("an outage that starts after an accepted check alerts once 30 minutes later, counted apart from that check", () => {
		const ran = countSettleCheck(undefined, inconclusive, 0);
		const down = countSettleCheck(ran.counts, unavailable, 10 * MINUTE_MS);
		const before = countSettleCheck(down.counts, unavailable, 39 * MINUTE_MS);
		const at = countSettleCheck(before.counts, unavailable, 40 * MINUTE_MS);
		const after = countSettleCheck(at.counts, unavailable, 50 * MINUTE_MS);
		expect([down.alert, before.alert, at.alert, after.alert]).toEqual([
			false,
			false,
			true,
			false,
		]);
		expect(after.counts).toEqual({
			first_checked_at: 0,
			failed_checks: 1,
			unavailable_checks: 4,
			unavailable_since: 10 * MINUTE_MS,
			unavailable_alerted: true,
		});
	});
	test.each(["confirmed", "failed", "inconclusive"] as const)(
		"a response of %s ends the outage and restarts the alert window",
		(outcome) => {
			const down = countSettleCheck(undefined, unavailable, 0);
			const first = countSettleCheck(down.counts, unavailable, 30 * MINUTE_MS);
			const restored = countSettleCheck(
				first.counts,
				foldSettleChecks([{ source: "s0", outcome }]),
				31 * MINUTE_MS,
			);
			expect(restored.counts).toMatchObject({
				unavailable_since: null,
				unavailable_alerted: false,
				unavailable_checks: 2,
				failed_checks: outcome === "confirmed" ? 0 : 1,
			});
			const restart = countSettleCheck(
				restored.counts,
				unavailable,
				32 * MINUTE_MS,
			);
			expect(restart.alert).toBe(false);
			expect(
				countSettleCheck(restart.counts, unavailable, 62 * MINUTE_MS).alert,
			).toBe(true);
		},
	);
});
