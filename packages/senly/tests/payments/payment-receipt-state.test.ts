import { describe, expect, it } from "vitest";

import {
	isClaimableReceipt,
	isReceiptSettled,
	isUnverifiedPaymentReceipt,
} from "@/core/payments/payment-receipt-state";

const receipt = (
	fields: Partial<{
		matched_invoice_id: string | null;
		payment_intent_id: string | null;
		verification: unknown;
	}> = {},
) => ({
	matched_invoice_id: fields.matched_invoice_id ?? null,
	payment_intent_id: fields.payment_intent_id ?? null,
	raw_payload:
		fields.verification === undefined
			? { callback: {} }
			: { callback: {}, verification: fields.verification },
});

const unverified = { status: "unverified", reason: "verification_unavailable" };
const conflicting = { status: "conflicting" };

describe("isUnverifiedPaymentReceipt", () => {
	it("reads any verification marker as unverified", () => {
		expect(isUnverifiedPaymentReceipt(receipt())).toBe(false);
		expect(
			isUnverifiedPaymentReceipt(receipt({ verification: unverified })),
		).toBe(true);
		expect(
			isUnverifiedPaymentReceipt(receipt({ verification: conflicting })),
		).toBe(true);
		expect(isUnverifiedPaymentReceipt({ raw_payload: null })).toBe(false);
	});
});

describe("isReceiptSettled", () => {
	it("settles a verified receipt or one that paid an invoice", () => {
		expect(isReceiptSettled(receipt())).toBe(true);
		expect(
			isReceiptSettled(
				receipt({ matched_invoice_id: "inv_1", verification: conflicting }),
			),
		).toBe(true);
	});

	it("leaves an unverified receipt unsettled even when an intent holds it", () => {
		expect(isReceiptSettled(receipt({ verification: unverified }))).toBe(false);
		expect(
			isReceiptSettled(
				receipt({ payment_intent_id: "pi_1", verification: conflicting }),
			),
		).toBe(false);
	});
});

describe("isClaimableReceipt", () => {
	it("lets an STK intent claim only a verified receipt nothing holds", () => {
		expect(isClaimableReceipt(receipt())).toBe(true);
		expect(isClaimableReceipt(receipt({ verification: unverified }))).toBe(
			false,
		);
		expect(isClaimableReceipt(receipt({ payment_intent_id: "pi_1" }))).toBe(
			false,
		);
		expect(isClaimableReceipt(receipt({ matched_invoice_id: "inv_1" }))).toBe(
			false,
		);
	});
});
