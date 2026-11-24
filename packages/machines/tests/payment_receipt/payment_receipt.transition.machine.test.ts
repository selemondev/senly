import { describe, expect, it } from "vitest";

import { PaymentReceiptStatus } from "../../src/payment_receipt/payment_receipt.machine.js";
import {
	paymentReceiptLifecycle,
	transitionPaymentReceipt,
} from "../../src/payment_receipt/payment_receipt.transition.machine.js";

describe("paymentReceiptLifecycle", () => {
	it.each([
		["DETECTED", "SETTLE", "SETTLED"],
		["DETECTED", "NO_MATCH", "UNMATCHED"],
		["UNMATCHED", "SETTLE", "SETTLED"],
	] as const)("%s on %s gives %s", (status, type, expected) => {
		expect(transitionPaymentReceipt(status, { type })).toBe(expected);
	});

	it.each(
		Object.values(PaymentReceiptStatus).filter(
			(status) => status !== "DETECTED" && status !== "UNMATCHED",
		),
	)("refuses to settle a %s receipt", (status) => {
		expect(() => transitionPaymentReceipt(status, { type: "SETTLE" })).toThrow(
			expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
		);
	});

	it("leads only into SETTLED and UNMATCHED until a step writes the other statuses", () => {
		const targets = paymentReceiptLifecycle
			.graph()
			.states.flatMap((state) => state.on.map((edge) => edge.target));
		expect(new Set(targets)).toEqual(new Set(["SETTLED", "UNMATCHED"]));
		expect(paymentReceiptLifecycle.graph().createdIn).toEqual([
			"DETECTED",
			"SETTLED",
			"UNMATCHED",
		]);
	});
});
