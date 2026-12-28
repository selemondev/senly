import { providerPaymentError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { MPESA_ERROR_SOURCE } from "../../src/daraja/index.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("Daraja codes listed in the M-PESA standard", () => {
	it.each(["26", "100000001"])(
		"the temporary M-PESA API code %s maps to a provider retry error, not unknown_error",
		(code) => {
			const { error } = providerPaymentError(
				"collect",
				code,
				AT,
				MPESA_ERROR_SOURCE,
			);

			expect(["provider_unavailable", "rate_limit_exceeded"]).toContain(
				error.code,
			);
		},
	);

	it("the HTTP errorCode 404.001.01 maps to resource_not_found", () => {
		const { error } = providerPaymentError(
			"collect",
			"404.001.01",
			AT,
			MPESA_ERROR_SOURCE,
		);

		expect(error.code).toBe("resource_not_found");
	});

	it("the HTTP errorCode 405.001 (method not allowed) maps to internal_server_error", () => {
		const { error } = providerPaymentError(
			"collect",
			"405.001",
			AT,
			MPESA_ERROR_SOURCE,
		);

		expect(error.code).toBe("internal_server_error");
	});

	it.each(["11", "2006"])(
		"the reversal ResultCode %s (account not active) maps to reversal_not_accepted",
		(code) => {
			expect(
				providerPaymentError("refund", code, AT, MPESA_ERROR_SOURCE).error.code,
			).toBe("reversal_not_accepted");
		},
	);

	it("the reversal ResultCode 2028 maps to initiator_rejected", () => {
		expect(
			providerPaymentError("refund", "2028", AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("initiator_rejected");
	});

	it("reversal ResultCode 21 (initiator lacks the reversal role) maps to initiator_rejected", () => {
		expect(
			providerPaymentError("refund", 21, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("initiator_rejected");
	});
});
