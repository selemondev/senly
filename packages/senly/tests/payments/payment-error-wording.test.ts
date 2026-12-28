import { DARAJA_PROVIDER_ID } from "@senly/provider/daraja/protocol";
import { describe, expect, test } from "vitest";

import {
	paymentErrorForOwner,
	storedErrorForOwner,
} from "@/core/payments/provider-errors";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";

const at = new Date("2026-11-23T08:00:00.000Z");

describe("payment error wording on a server with no active provider", () => {
	test("words payment_method_inactive for an inactive provider", () => {
		expect(
			paymentErrorForOwner(
				createInactivePaymentRegistry(),
				{ provider: DARAJA_PROVIDER_ID },
				"payment_method_inactive",
				at,
			),
		).toEqual({
			type: "invalid_request_error",
			code: "payment_method_inactive",
			message:
				"The payment provider is inactive on this server, so Senly sent nothing to it.",
			action:
				"Set the provider variables that inspectProviders() reports as missing or invalid, restart the server, then retry the operation.",
			agent: {
				retry: "none",
				needs_customer: false,
				instruction:
					"Do not retry until the merchant fixes the provider settings and restarts the server.",
			},
			url: "https://senly.dev/docs/errors/payment-method-inactive",
			provider_code: null,
			timestamp: "2026-11-23T08:00:00.000Z",
		});
	});

	test("keeps the inactive provider's network name and its own codes", () => {
		const registry = createInactivePaymentRegistry();
		const owner = { provider: DARAJA_PROVIDER_ID };

		expect(
			paymentErrorForOwner(registry, owner, "unknown_error", at).message,
		).toBe("M-PESA returned a result code Senly does not recognise.");
		expect(
			storedErrorForOwner(registry, owner, "invalid_request_payload", at).code,
		).toBe("invalid_request_payload");
	});

	test("falls back to core wording for a provider id the server does not know", () => {
		const registry = new ProviderRegistry();
		const owner = { provider: "RETIRED_PROVIDER" };

		expect(
			paymentErrorForOwner(registry, owner, "unknown_error", at).message,
		).toBe("Payment network returned a result code Senly does not recognise.");
		expect(
			storedErrorForOwner(registry, owner, "invalid_request_payload", at).code,
		).toBe("unknown_error");
		expect(
			paymentErrorForOwner(registry, owner, "payment_method_inactive", at).code,
		).toBe("payment_method_inactive");
	});
});
