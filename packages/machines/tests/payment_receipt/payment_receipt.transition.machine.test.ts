import { describe, expect, it } from "vitest";

import { PaymentReceiptStatus } from "../../src/payment_receipt/payment_receipt.machine.js";
import {
	paymentReceiptLifecycle,
	transitionPaymentReceipt,
} from "../../src/payment_receipt/payment_receipt.transition.machine.js";

describe("paymentReceiptLifecycle", () => {
	it.each([
		["DETECTED", "HOLD", "HELD"],
		["DETECTED", "IGNORE", "IGNORED"],
		["DETECTED", "SETTLE", "SETTLED"],
		["DETECTED", "NO_MATCH", "UNMATCHED"],
		["DETECTED", "REVIEW", "NEEDS_REVIEW"],
		["UNMATCHED", "HOLD", "HELD"],
		["UNMATCHED", "IGNORE", "IGNORED"],
		["UNMATCHED", "SETTLE", "SETTLED"],
		["NEEDS_REVIEW", "HOLD", "HELD"],
		["NEEDS_REVIEW", "IGNORE", "IGNORED"],
		["NEEDS_REVIEW", "SETTLE", "SETTLED"],
		["HELD", "SETTLE", "SETTLED"],
		["HELD", "NO_MATCH", "UNMATCHED"],
	] as const)("%s on %s gives %s", (status, type, expected) => {
		expect(transitionPaymentReceipt(status, { type })).toBe(expected);
	});

	it.each(
		Object.values(PaymentReceiptStatus).filter(
			(status) =>
				status !== "DETECTED" &&
				status !== "UNMATCHED" &&
				status !== "NEEDS_REVIEW" &&
				status !== "HELD",
		),
	)("refuses to settle a %s receipt", (status) => {
		expect(() => transitionPaymentReceipt(status, { type: "SETTLE" })).toThrow(
			expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
		);
	});

	it.each(
		Object.values(PaymentReceiptStatus).filter(
			(status) => status !== "DETECTED",
		),
	)("sends only a DETECTED receipt to review, never a %s one", (status) => {
		expect(() => transitionPaymentReceipt(status, { type: "REVIEW" })).toThrow(
			expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
		);
	});

	it("leads into HELD, IGNORED, SETTLED, UNMATCHED and NEEDS_REVIEW", () => {
		const targets = paymentReceiptLifecycle
			.graph()
			.states.flatMap((state) => state.on.map((edge) => edge.target));
		expect(new Set(targets)).toEqual(
			new Set(["HELD", "IGNORED", "SETTLED", "UNMATCHED", "NEEDS_REVIEW"]),
		);
		expect(paymentReceiptLifecycle.graph().createdIn).toEqual([
			"DETECTED",
			"HELD",
			"IGNORED",
			"SETTLED",
			"UNMATCHED",
		]);
	});
});
