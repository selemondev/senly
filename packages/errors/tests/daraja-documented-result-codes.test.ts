import { PaymentProviders } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { createProviderError, createRefundError } from "../src/index.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("Daraja codes listed in the M-PESA standard", () => {
	it.each(["26", "100000001"])(
		"the temporary M-PESA API code %s maps to a provider retry error, not unknown_error",
		(code) => {
			const { error } = createProviderError(PaymentProviders.DARAJA, code);

			expect(["provider_unavailable", "rate_limit_exceeded"]).toContain(
				error.code,
			);
		},
	);

	it("the HTTP errorCode 404.001.01 maps to resource_not_found", () => {
		const { error } = createProviderError(
			PaymentProviders.DARAJA,
			"404.001.01",
		);

		expect(error.code).toBe("resource_not_found");
	});

	it("the HTTP errorCode 405.001 maps to a named configuration error, not unknown_error", () => {
		const { error } = createProviderError(PaymentProviders.DARAJA, "405.001");

		expect(error.code).not.toBe("unknown_error");
	});

	it.each(["11", "2006", "2028"])(
		"the documented reversal ResultCode %s maps to a named refund error, not unknown_error",
		(code) => {
			expect(
				createRefundError(PaymentProviders.DARAJA, code, AT).code,
			).not.toBe("unknown_error");
		},
	);

	it("reversal ResultCode 21 (initiator lacks the reversal role) maps to initiator_rejected", () => {
		expect(createRefundError(PaymentProviders.DARAJA, 21, AT).code).toBe(
			"initiator_rejected",
		);
	});
});
