import { ApiError, ProviderUnavailableError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import {
	ConfirmedSettleCheck,
	countSettleCheck,
	foldSettleChecks,
	type SourceCheck,
} from "@/core/payments/settle-check";
import { DARAJA_TOKEN_FETCH_FAILURE_CODE } from "@/core/providers/daraja/initiation-outcome";
import { isTransactionStatusQueryUnavailable } from "@/core/providers/daraja/status-query";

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
});

describe("isTransactionStatusQueryUnavailable", () => {
	const timeout = new Error("The operation timed out.");
	timeout.name = "TimeoutError";

	test.each([
		{ case: "a failed fetch", error: new TypeError("fetch failed") },
		{ case: "a timeout", error: timeout },
		{ case: "a provider outage", error: new ProviderUnavailableError() },
		{
			case: "a failed token fetch",
			error: new ApiError("down", DARAJA_TOKEN_FETCH_FAILURE_CODE, 500),
		},
		{ case: "HTTP 429", error: new ApiError("busy", "rate_limited", 429) },
		{ case: "HTTP 503", error: new ApiError("down", "500.003.1001", 503) },
	])("counts $case as unavailable", ({ error }) => {
		expect(isTransactionStatusQueryUnavailable(error)).toBe(true);
	});

	test.each([
		{ case: "a missing base URL", error: new Error("SENLY_URL is not set") },
		{
			case: "a missing initiator credential",
			error: new Error("DARAJA_SECURITY_CREDENTIAL is not set"),
		},
		{
			case: "an acknowledgement without OriginatorConversationID",
			error: new Error(
				"Daraja transaction status acknowledgement has no OriginatorConversationID.",
			),
		},
		{ case: "HTTP 400", error: new ApiError("bad", "invalid_request", 400) },
	])("counts $case as a check that ran", ({ error }) => {
		expect(isTransactionStatusQueryUnavailable(error)).toBe(false);
	});
});
