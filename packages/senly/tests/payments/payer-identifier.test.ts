import { describe, expect, it } from "vitest";

import { paymentMethodResponse } from "@/core/db/adapters/internal/responses/catalog";
import { resolvedIntentPhone } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import {
	maskPayer,
	payerFits,
	phoneNumberOfPayer,
} from "@/core/payments/payer-identifier";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	type PaymentIntentResponse,
	paymentMethodResponseSchema,
} from "@/core/schemas";
import { payerHash } from "@/core/security/instance-key";
import type { PaymentAttemptRecord } from "@/core/types/context";
import type { DbPaymentMethod } from "@/core/types/db/schema/db";
import { partialFake } from "@/test-support/partial-fake";

const WALLET = "0x52908400098527886E0F7030069857D2E4169EE7";
const METHOD_ID = "019a0000-0000-7000-8000-000000000001";
const CUSTOMER_ID = "019a0000-0000-7000-8000-000000000002";
const STAMP = new Date("2026-11-26T00:00:00.000Z");

describe("payerFits", () => {
	it.each([
		[
			{ type: "phone", value: "254712345678" },
			{ type: "phone", prefixes: ["2547", "2541"] },
			true,
		],
		[
			{ type: "phone", value: "254612345678" },
			{ type: "phone", prefixes: ["2547", "2541"] },
			false,
		],
		[
			{ type: "address", value: WALLET },
			{ type: "phone", prefixes: ["2547"] },
			false,
		],
		[{ type: "address", value: WALLET }, { type: "address" }, true],
		[{ type: "phone", value: "254712345678" }, { type: "address" }, false],
	] as const)("%o against %o is %s", (payer, rule, fits) => {
		expect(payerFits(payer, rule)).toBe(fits);
	});
});

describe("maskPayer", () => {
	it("shows a phone payer as its local prefix and last four digits", () => {
		expect(maskPayer({ type: "phone", value: "254712343813" })).toBe(
			"07••••3813",
		);
	});

	it("shows a wallet address as its first six and last four characters", () => {
		expect(maskPayer({ type: "address", value: WALLET })).toBe(
			"0x5290••••9EE7",
		);
	});

	it("hides a wallet address of ten characters or fewer completely", () => {
		expect(maskPayer({ type: "address", value: "0x12345678" })).toBe("••••");
	});
});

describe("payerHash", () => {
	it("is the hex HMAC of the type and value under the instance's payer key", () => {
		expect(
			payerHash("payer-test-secret", { type: "phone", value: "+254712345678" }),
		).toBe("3640e75b6ab9e71153fe735e8398ef740ccf3ad33bed96e0c8428d0a22631a02");
	});

	it("gives the same value a different hash under another payer type", () => {
		expect(
			payerHash("payer-test-secret", {
				type: "address",
				value: "+254712345678",
			}),
		).toBe("25cd507ec95ad3b2ea2bc1ce835534da399ce1c680de4fbf8029b4863cbc4a2d");
	});
});

describe("phoneNumberOfPayer", () => {
	it.each([
		[
			{ payer_type: "phone", payer_identifier: "+254712345678" },
			"+254712345678",
		],
		[{ payer_type: "address", payer_identifier: WALLET }, null],
		[{ payer_type: "wallet", payer_identifier: WALLET }, null],
		[{ payer_type: null, payer_identifier: WALLET }, null],
		[{ payer_type: "phone", payer_identifier: "" }, null],
	] as const)("%o returns %o", (payer, expected) => {
		expect(phoneNumberOfPayer(payer)).toBe(expected);
	});
});

describe("paymentMethodResponse", () => {
	const methodRow = (payerType: string, payerIdentifier: string) =>
		partialFake<DbPaymentMethod>({
			id: METHOD_ID,
			customer_id: CUSTOMER_ID,
			payment_provider: "DARAJA",
			payer_type: payerType,
			payer_identifier: payerIdentifier,
			payer_hash: null,
			is_default: true,
			metadata: {},
			deleted: false,
			last_used_at: null,
			deleted_at: null,
			created_at: STAMP,
			updated_at: STAMP,
		});

	it("serves the phone number for a phone payer", () => {
		const response = paymentMethodResponse(methodRow("phone", "+254712345678"));

		expect(response.phone_number).toBe("+254712345678");
		expect(paymentMethodResponseSchema.parse(response).phone_number).toBe(
			"+254712345678",
		);
	});

	it("never serves a wallet address in phone_number", () => {
		const response = paymentMethodResponse(methodRow("address", WALLET));

		expect(response.phone_number).toBe("");
		expect(response.phone_number).not.toContain(WALLET);
		expect(paymentMethodResponseSchema.parse(response).phone_number).toBe("");
	});
});

describe("resolvedIntentPhone", () => {
	it("never returns a wallet address from a non-phone attempt", () => {
		expect(
			resolvedIntentPhone(
				{},
				{ payer_type: "address", payer_identifier: WALLET },
			),
		).toBe("");
		expect(
			resolvedIntentPhone(
				{},
				{ payer_type: "phone", payer_identifier: "+254712345678" },
			),
		).toBe("+254712345678");
	});

	it("never serves a wallet address in servePaymentIntent phone_number", async () => {
		const intent = partialFake<PaymentIntentResponse>({
			id: "pi_1",
			provider: "DARAJA",
			phone_number: "",
			last_error: null,
		});
		const attempt = partialFake<PaymentAttemptRecord>({
			id: "pa_1",
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			network: "mpesa",
			flow: "PUSH_PROMPT",
			status: "STARTED",
			payer_type: "address",
			payer_identifier: WALLET,
			last_error: null,
		});
		const served = await servePaymentIntent(
			{
				internalAdapter: {
					findLatestPaymentAttempts: async () => new Map([["pi_1", attempt]]),
				},
				paymentRegistry: new ProviderRegistry(),
			},
			intent,
		);
		expect(served.phone_number).toBe("");
	});
});
