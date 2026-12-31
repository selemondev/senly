import {
	guidanceForErrorCode,
	paymentErrorDefinitionFor,
	paymentErrorFor,
	providerPaymentError,
} from "@senly/errors";
import { describe, expect, it } from "vitest";

import { MPESA_ERROR_SOURCE, darajaErrors } from "../../src/daraja/index.js";
import SERVED from "./fixtures/mpesa-served-errors.json";

const AT = new Date("2030-01-01T00:00:00.000Z");

const PAYOUT_CODES = Object.keys(SERVED).filter((code) =>
	code.startsWith("payout_"),
);

for (const operation of ["payout", "refund"] as const) {
	it.each([...darajaErrors.codes[operation].entries()])(
		`${operation} returns the registered error for %s`,
		(providerCode, code) => {
			const { error } = providerPaymentError(
				operation,
				providerCode,
				AT,
				MPESA_ERROR_SOURCE,
			);
			expect(error).toMatchObject({
				code,
				provider_code: providerCode,
				timestamp: AT.toISOString(),
			});
			for (const field of [
				error.type,
				error.code,
				error.message,
				error.action,
				error.url,
			]) {
				expect(field.trim()).not.toBe("");
			}
			if (operation === "refund")
				expect(`${error.message} ${error.action}`).not.toMatch(/customer/i);
		},
	);
}

describe("refund errors from Daraja reversal result codes", () => {
	it("maps code 1 to the business balance, not the customer's", () => {
		expect(
			providerPaymentError("refund", 1, AT, MPESA_ERROR_SOURCE).error,
		).toEqual({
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
			url: "https://senly.dev/docs/errors/reversal-insufficient-balance",
			provider_code: "1",
			timestamp: AT.toISOString(),
		});
	});

	it("maps 2001 to the initiator, not a wrong PIN", () => {
		expect(
			providerPaymentError("refund", "2001", AT, MPESA_ERROR_SOURCE).error,
		).toMatchObject({
			type: "authentication_error",
			code: "initiator_rejected",
			provider_code: "2001",
		});
	});

	it("keeps the raw code of an unknown reversal result", () => {
		expect(
			providerPaymentError("refund", 1032, AT, MPESA_ERROR_SOURCE).error,
		).toMatchObject({
			code: "unknown_error",
			provider_code: "1032",
		});
	});
});

describe("payout errors from Daraja B2C result codes", () => {
	it("maps code 1 to the business balance", () => {
		const error = providerPaymentError(
			"payout",
			1,
			AT,
			MPESA_ERROR_SOURCE,
		).error;
		expect(error.code).toBe("payout_insufficient_balance");
		expect(error.provider_code).toBe("1");
		expect(error.agent.retry).toBe("none");
	});

	it.each([2001, "2001"])("maps payout credential rejection %s", (code) => {
		expect(
			providerPaymentError("payout", code, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("payout_initiator_rejected");
	});

	it("maps the locked credential and the invalid recipient to their own codes", () => {
		expect(
			providerPaymentError("payout", 8006, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("payout_credential_locked");
		expect(
			providerPaymentError("payout", 2040, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("payout_recipient_rejected");
	});

	it("turns an unmapped code into unknown_error and keeps the raw code", () => {
		const error = providerPaymentError(
			"payout",
			"9999",
			AT,
			MPESA_ERROR_SOURCE,
		).error;
		expect(error.code).toBe("unknown_error");
		expect(error.provider_code).toBe("9999");
	});
});

describe("payout registry entries", () => {
	it("registers every code the B2C map can return", () => {
		for (const code of darajaErrors.codes.payout.values()) {
			expect(SERVED, code).toHaveProperty(code);
		}
	});

	it("registers the codes the payout flow writes directly", () => {
		for (const code of [
			"payout_initiation_failed",
			"payout_outcome_unknown",
			"payout_result_unapplied",
			"payout_late_success",
			"payout_amount_mismatch",
			"payout_no_response",
		]) {
			expect(PAYOUT_CODES).toContain(code);
		}
	});

	it.each(PAYOUT_CODES)("exposes %s through guidanceForErrorCode", (code) => {
		const guidance = guidanceForErrorCode(code, MPESA_ERROR_SOURCE);
		expect(guidance?.action.trim()).toBeTruthy();
		expect(guidance?.agent.instruction.trim()).toBeTruthy();
	});

	it("never tells an agent to create a second payout while one is unresolved", () => {
		for (const code of [
			"payout_outcome_unknown",
			"payout_result_unapplied",
			"payout_late_success",
			"payout_amount_mismatch",
		]) {
			const { agent } = paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE);
			expect(agent.retry, code).toBe("none");
			expect(agent.instruction, code).toMatch(
				/not create another payout|never create another payout/i,
			);
		}
	});
});
