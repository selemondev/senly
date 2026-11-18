import { PaymentProviders } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	createPayoutError,
	guidanceForErrorCode,
	paymentErrorFor,
} from "../src/index.js";
import { DARAJA_B2C_ERROR_CODES } from "../src/providers/daraja/error-codes.js";
import { DARAJA_ERROR_REGISTRY } from "../src/providers/daraja/registry.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

const PAYOUT_CODES = Object.keys(DARAJA_ERROR_REGISTRY).filter((code) =>
	code.startsWith("payout_"),
);

describe("payout errors from Daraja B2C result codes", () => {
	it.each([...DARAJA_B2C_ERROR_CODES.keys()])(
		"builds a full Senly error for B2C code %s",
		(providerCode) => {
			const error = createPayoutError(
				PaymentProviders.DARAJA,
				providerCode,
				AT,
			);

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
		const error = createPayoutError(PaymentProviders.DARAJA, 1, AT);
		expect(error.code).toBe("payout_insufficient_balance");
		expect(error.provider_code).toBe("1");
		expect(error.agent.retry).toBe("none");
	});

	it("maps the numeric and string forms of a code alike", () => {
		expect(createPayoutError(PaymentProviders.DARAJA, 2001, AT).code).toBe(
			createPayoutError(PaymentProviders.DARAJA, "2001", AT).code,
		);
	});

	it("maps the locked credential and the invalid recipient to their own codes", () => {
		expect(createPayoutError(PaymentProviders.DARAJA, 8006, AT).code).toBe(
			"payout_credential_locked",
		);
		expect(createPayoutError(PaymentProviders.DARAJA, 2040, AT).code).toBe(
			"payout_recipient_rejected",
		);
	});

	it("turns an unmapped code into unknown_error and keeps the raw code", () => {
		const error = createPayoutError(PaymentProviders.DARAJA, "9999", AT);
		expect(error.code).toBe("unknown_error");
		expect(error.provider_code).toBe("9999");
	});

	it("does not reuse payment or reversal meaning for B2C code 1", () => {
		expect(createPayoutError(PaymentProviders.DARAJA, 1, AT).code).not.toBe(
			"reversal_insufficient_balance",
		);
	});
});

describe("payout registry entries", () => {
	it("registers every code the B2C map can return", () => {
		for (const code of DARAJA_B2C_ERROR_CODES.values()) {
			expect(DARAJA_ERROR_REGISTRY, code).toHaveProperty(code);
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
		const entry =
			DARAJA_ERROR_REGISTRY[code as keyof typeof DARAJA_ERROR_REGISTRY];
		expect(entry.code).toBe(code);
		expect(entry.message).toMatch(/^[A-Z].*\.$/);
		expect(entry.action).toMatch(/^[A-Z].*\.$/);
		expect(entry.agent.instruction).toMatch(/^[A-Z].*\.$/);
		expect(entry.url).toBe(
			`https://senly.dev/docs/errors/${code.replaceAll("_", "-")}`,
		);
		expect(["same_request", "new_payment", "after_wait", "none"]).toContain(
			entry.agent.retry,
		);
		expect(typeof entry.agent.needs_customer).toBe("boolean");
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
		const guidance = guidanceForErrorCode(code);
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
			const { agent } =
				DARAJA_ERROR_REGISTRY[code as keyof typeof DARAJA_ERROR_REGISTRY];
			expect(agent.retry, code).toBe("none");
			expect(agent.instruction, code).toMatch(
				/not create another payout|never create another payout/i,
			);
		}
	});

	it("stamps the registry entry onto a payment error", () => {
		const error = paymentErrorFor("payout_late_success", AT, null, "DARAJA");
		expect(error.code).toBe("payout_late_success");
		expect(error.provider_code).toBeNull();
	});
});
