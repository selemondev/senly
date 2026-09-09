import { PaymentProviders } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { createProviderError } from "../src/index.js";
import { DARAJA_ERROR_ADAPTER } from "../src/providers/daraja/error-codes.js";
import { getProviderAdapter } from "../src/providers/utils/index.js";
import { normalizeProviderErrorCode } from "../src/utils.js";

describe("provider error normalization", () => {
	it("normalizes string and numeric provider result codes", () => {
		expect(normalizeProviderErrorCode(" 1032 ")).toBe("1032");
		expect(normalizeProviderErrorCode(1)).toBe("1");
	});

	it("selects the registered provider adapter", () => {
		expect(getProviderAdapter(PaymentProviders.DARAJA)).toBe(
			DARAJA_ERROR_ADAPTER,
		);
	});

	it("maps a Daraja result to its canonical public response", () => {
		expect(createProviderError(PaymentProviders.DARAJA, "1")).toEqual({
			error: {
				provider: PaymentProviders.DARAJA,
				statusCode: 402,
				code: "insufficient_funds",
				type: "PAYMENT_ERROR",
				message: "Insufficient funds.",
				details: {
					description:
						"The customer's M-PESA account does not have enough balance to complete this transaction.",
					url: "/errors/insufficient-funds",
				},
			},
		});
	});

	it("uses the canonical unknown error for unmapped provider codes", () => {
		const response = createProviderError(
			PaymentProviders.DARAJA,
			"unmapped-provider-code",
		);

		expect(response.error).toMatchObject({
			provider: PaymentProviders.DARAJA,
			statusCode: 500,
			code: "unknown_error",
			type: "API_ERROR",
		});
	});
});
