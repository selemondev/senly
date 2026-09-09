import { describe, expect, it } from "vitest";

import { isCallbackAmountAcceptable } from "@/core/payments/callback-amount";

describe("isCallbackAmountAcceptable (F2)", () => {
	it("accepts a callback whose amount equals the requested amount", () => {
		expect(isCallbackAmountAcceptable(1500, 1500)).toBe(true);
	});

	it("rejects an underpayment", () => {
		expect(isCallbackAmountAcceptable(1500, 50)).toBe(false);
	});

	it("rejects an overpayment", () => {
		expect(isCallbackAmountAcceptable(1500, 1501)).toBe(false);
	});

	it("rejects a zero reported amount against a non-zero request", () => {
		expect(isCallbackAmountAcceptable(1500, 0)).toBe(false);
	});

	it("refuses to settle a callback that omits the amount (unverifiable — defer to sweep)", () => {
		// A genuine STK success always carries the collected Amount; a missing amount
		// cannot be verified, so it must NOT settle for the full requested amount.
		// Returning false withholds settlement and leaves the intent for the sweep.
		expect(isCallbackAmountAcceptable(1500, undefined)).toBe(false);
	});

	it("accepts a non-whole-shilling expectation settled at the whole shilling M-PESA collected", () => {
		// Expected KSh 116.58 (VAT-inclusive, 11658 minor units) is collected by
		// M-PESA as KSh 117 = 11700 minor units. This must settle, not be refused.
		expect(isCallbackAmountAcceptable(11658, 11700)).toBe(true);
	});

	it("still rejects a genuine mismatch on a non-whole-shilling expectation", () => {
		// Reported KSh 116 (underpaid) against an expected KSh 116.58 → not the
		// KSh 117 we asked M-PESA to move.
		expect(isCallbackAmountAcceptable(11658, 11600)).toBe(false);
		// A raw echo of the sub-shilling cents (M-PESA never reports cents) is refused.
		expect(isCallbackAmountAcceptable(11658, 11658)).toBe(false);
	});
});
