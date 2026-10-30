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
		expect(isCallbackAmountAcceptable(1500, undefined)).toBe(false);
	});

	it("accepts a non-whole-shilling expectation settled at the whole shilling M-PESA collected", () => {
		expect(isCallbackAmountAcceptable(11658, 11700)).toBe(true);
	});

	it("still rejects a genuine mismatch on a non-whole-shilling expectation", () => {
		expect(isCallbackAmountAcceptable(11658, 11600)).toBe(false);
		expect(isCallbackAmountAcceptable(11658, 11658)).toBe(false);
	});
});
