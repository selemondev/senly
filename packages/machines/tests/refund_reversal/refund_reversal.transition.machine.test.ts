import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	canTransitionRefundReversal,
	refundReversalLifecycle,
	transitionRefundReversal,
} from "../../src/refund_reversal/refund_reversal.transition.machine.js";

describe("refundReversalLifecycle", () => {
	it.each([
		["PROCESS", ["not_processing"]],
		["WAIT_FOR_RECEIPT", ["unsent", "awaiting_receipt"]],
		["REQUEST", ["unsent", "awaiting_receipt"]],
		["FAIL_UNSENT", ["unsent", "awaiting_receipt"]],
		["ACK", ["requested", "outcome_unknown", "unconfirmed"]],
		["REJECT", ["requested", "outcome_unknown", "unconfirmed"]],
		["RELEASE", ["requested", "unconfirmed"]],
		["OUTCOME_UNKNOWN", ["requested", "outcome_unknown", "unconfirmed"]],
		["FLAG_UNCONFIRMED", ["requested", "outcome_unknown"]],
		[
			"RESULT_NOT_RECEIVED",
			["acknowledged", "reconciliation_pending", "claimed_by_another_refund"],
		],
	] as const)("allows %s only from %j", (type, sources) => {
		expect(refundReversalLifecycle.sources({ type })).toEqual(sources);
	});

	it("records an acknowledgement as acknowledged, or as pending reconciliation once flagged unconfirmed", () => {
		expect(transitionRefundReversal("requested", { type: "ACK" })).toBe(
			"acknowledged",
		);
		expect(transitionRefundReversal("unconfirmed", { type: "ACK" })).toBe(
			"reconciliation_pending",
		);
		expect(
			transitionRefundReversal("unconfirmed", { type: "OUTCOME_UNKNOWN" }),
		).toBe("outcome_unknown");
	});

	it("never sends a second request while one is out", () => {
		for (const state of [
			"requested",
			"outcome_unknown",
			"unconfirmed",
			"acknowledged",
		] as const) {
			expect(canTransitionRefundReversal(state, { type: "REQUEST" })).toBe(
				false,
			);
		}
		expect(() =>
			transitionRefundReversal("not_processing", { type: "ACK" }),
		).toThrow(ApiError);
	});
});
