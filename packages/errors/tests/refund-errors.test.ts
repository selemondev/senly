import { PaymentProviders } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { createRefundError, paymentErrorFor } from "../src/index.js";
import { DARAJA_REVERSAL_ERROR_CODES } from "../src/providers/daraja/error-codes.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("refund errors from Daraja reversal result codes", () => {
	it.each([...DARAJA_REVERSAL_ERROR_CODES.keys()])(
		"builds a full Senly error for reversal code %s",
		(providerCode) => {
			const error = createRefundError(
				PaymentProviders.DARAJA,
				providerCode,
				AT,
			);

			expect(error.code).toBe(DARAJA_REVERSAL_ERROR_CODES.get(providerCode));
			expect(error.provider_code).toBe(providerCode);
			expect(error.timestamp).toBe(AT.toISOString());
			for (const field of [
				error.type,
				error.code,
				error.message,
				error.action,
				error.url,
			]) {
				expect(field.trim()).not.toBe("");
			}
			expect(`${error.message} ${error.action}`).not.toMatch(/customer/i);
		},
	);

	it("maps code 1 to the business balance, not the customer's", () => {
		expect(createRefundError(PaymentProviders.DARAJA, 1, AT)).toEqual({
			type: "payment_error",
			code: "reversal_insufficient_balance",
			message:
				"The M-PESA business account balance was too low to reverse this payment.",
			action:
				"Top up the M-PESA business account, then refund the payment again.",
			agent: {
				retry: "none",
				needs_customer: false,
				instruction:
					"Do not retry until the M-PESA business account is topped up; then retry the refund with POST /refunds/:id/process.",
			},
			url: "https://senly.app/docs/errors/reversal-insufficient-balance",
			provider_code: "1",
			timestamp: AT.toISOString(),
		});
	});

	it("maps 2001 to the initiator, not a wrong PIN", () => {
		expect(
			createRefundError(PaymentProviders.DARAJA, "2001", AT),
		).toMatchObject({
			type: "authentication_error",
			code: "initiator_rejected",
			provider_code: "2001",
		});
	});

	it("keeps the raw code of an unknown reversal result", () => {
		expect(createRefundError(PaymentProviders.DARAJA, 1032, AT)).toMatchObject({
			code: "unknown_error",
			provider_code: "1032",
		});
	});

	it.each([
		"reversal_missing_transaction",
		"refund_exceeds_refundable",
		"reversal_receipt_not_found",
		"reversal_not_accepted",
		"refund_initiation_failed",
	] as const)("describes %s from the registry", (code) => {
		const error = paymentErrorFor(code, AT);

		expect(error.code).toBe(code);
		expect(error.message).toMatch(/^[A-Z].*\.$/);
		expect(error.action).toMatch(/^[A-Z].*\.$/);
		expect(error.url).toBe(
			`https://senly.app/docs/errors/${code.replaceAll("_", "-")}`,
		);
	});
});
