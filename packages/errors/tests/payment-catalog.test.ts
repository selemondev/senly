import { describe, expect, it } from "vitest";

import {
	paymentErrorFor,
	customerPaymentMessage,
	guidanceForErrorCode,
	type PaymentErrorSource,
	PAYMENT_ERROR_DEFINITIONS,
} from "../src";

const at = new Date("2030-01-01T00:00:00Z");
const source = (code: string): PaymentErrorSource => ({
	networkName: "Shop",
	errors: {
		codes: {
			collect: new Map(),
			payout: new Map(),
			refund: new Map(),
			balance: new Map(),
		},
		fallback: "unknown_error",
		definitions: {
			missing_parameter: {
				...PAYMENT_ERROR_DEFINITIONS.invalid_amount,
				code,
				customerMessage: "Check the field.",
				agent: { ...PAYMENT_ERROR_DEFINITIONS.invalid_amount.agent },
			},
		},
	},
});

describe("payment error catalogs", () => {
	it("never serves an unrelated code or its advice under a different key", () => {
		const invalid = source("invalid_amount");
		expect(paymentErrorFor("missing_parameter", at, invalid).code).toBe(
			"unknown_error",
		);
		expect(guidanceForErrorCode("missing_parameter", invalid)).toBeUndefined();
		expect(customerPaymentMessage("missing_parameter", invalid)).not.toBe(
			"Check the field.",
		);
	});

	it("keeps a consumer from changing retry instructions for later payments", () => {
		const shop = source("missing_parameter");
		const first = paymentErrorFor("missing_parameter", at, shop);
		Reflect.set(first.agent, "instruction", "Retry everything.");
		expect(
			paymentErrorFor("missing_parameter", at, shop).agent.instruction,
		).not.toBe("Retry everything.");
	});
});
