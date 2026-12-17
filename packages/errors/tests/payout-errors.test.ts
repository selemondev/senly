import { describe, expect, it } from "vitest";

import {
	guidanceForErrorCode,
	MPESA_ERROR_SOURCE,
	paymentErrorFor,
	providerPaymentError,
} from "../src/index.js";
import { DARAJA_B2C_ERROR_CODES } from "../src/providers/daraja/error-codes.js";
import { MPESA_DEFINITIONS } from "./fixtures/mpesa-definitions.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

const definitionOf = (code: string) => {
	const entry = MPESA_DEFINITIONS[code];
	if (entry === undefined) throw new Error(`No M-PESA definition for ${code}`);
	return entry;
};

const PAYOUT_CODES = Object.keys(MPESA_DEFINITIONS).filter((code) =>
	code.startsWith("payout_"),
);

describe("payout errors from Daraja B2C result codes", () => {
	it.each([...DARAJA_B2C_ERROR_CODES.keys()])(
		"builds a full Senly error for B2C code %s",
		(providerCode) => {
			const error = providerPaymentError(
				"payout",
				providerCode,
				AT,
				MPESA_ERROR_SOURCE,
			).error;

			expect(error.code).toBe(DARAJA_B2C_ERROR_CODES.get(providerCode));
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
		},
	);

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

	it("maps the numeric and string forms of a code alike", () => {
		expect(
			providerPaymentError("payout", 2001, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe(
			providerPaymentError("payout", "2001", AT, MPESA_ERROR_SOURCE).error.code,
		);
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

	it("does not reuse payment or reversal meaning for B2C code 1", () => {
		expect(
			providerPaymentError("payout", 1, AT, MPESA_ERROR_SOURCE).error.code,
		).not.toBe("reversal_insufficient_balance");
	});
});

describe("payout registry entries", () => {
	it("registers every code the B2C map can return", () => {
		for (const code of DARAJA_B2C_ERROR_CODES.values()) {
			expect(MPESA_DEFINITIONS, code).toHaveProperty(code);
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

	it.each(PAYOUT_CODES)("gives %s complete third-person guidance", (code) => {
		const entry = definitionOf(code);
		expect(entry.code).toBe(code);
		expect(entry.message).toMatch(/^[A-Z].*\.$/);
		expect(entry.action).toMatch(/^[A-Z].*\.$/);
		expect(entry.agent.instruction).toMatch(/^[A-Z].*\.$/);
		expect(entry.url).toBe(
			`https://senly.dev/docs/errors/${code.replaceAll("_", "-")}`,
		);
		expect([
			"same_request",
			"new_attempt",
			"new_request",
			"after_wait",
			"none",
		]).toContain(entry.agent.retry);
		expect([true, false]).toContain(entry.agent.needs_customer);
		for (const text of [entry.message, entry.action, entry.agent.instruction]) {
			expect(text).not.toMatch(/\b(you|your|we|our)\b/i);
		}
		expect(entry.agent.instruction).not.toMatch(
			/customer to|ask the|tell the/i,
		);
		if (entry.agent.retry === "after_wait") {
			expect(entry.agent.wait_seconds).toBeGreaterThan(0);
		} else {
			expect(entry.agent).not.toHaveProperty("wait_seconds");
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
			const { agent } = definitionOf(code);
			expect(agent.retry, code).toBe("none");
			expect(agent.instruction, code).toMatch(
				/not create another payout|never create another payout/i,
			);
		}
	});
});
