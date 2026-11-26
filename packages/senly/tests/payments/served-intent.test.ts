import { Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentAttemptRecord } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const intent = partialFake<PaymentIntentResponse>({
	id: "pi_01a13180-f046-7ed4-968b-28aff8815cfc",
	amount: 150_000,
	amount_received: 0,
	currency: Currency.KES,
	latest_attempt: null,
	next_action: null,
});

const attempt = (
	id: string,
	provider: string,
	payer_identifier = "254711000222",
) =>
	partialFake<PaymentAttemptRecord>({
		id,
		payment_intent_id: intent.id,
		status: "PENDING",
		provider,
		network: "mpesa",
		flow: "PUSH_PROMPT",
		amount: 150_000,
		currency: Currency.KES,
		asset_id: "KES",
		asset_symbol: "KES",
		asset_decimals: 2,
		asset_unit: "cent",
		asset_amount: 150_000n,
		payer_type: "phone",
		payer_identifier,
		next_action: { type: "approve_on_phone" },
		last_error: null,
		receipt_id: null,
		expires_at: new Date("2026-11-26T12:05:00.000Z"),
		created_at: new Date("2026-11-26T12:00:00.000Z"),
	});

const servedWith = (provider: string, expand?: readonly string[]) => {
	const latest = attempt("pat_01a13180-f046-7ed4-968b-28aff8815cfd", provider);
	return servePaymentIntent(
		{
			internalAdapter: {
				findLatestPaymentAttempts: async () => new Map([[intent.id, latest]]),
				listPaymentAttemptsForIntent: async () => [latest],
			},
			paymentRegistry: createTestPaymentRegistry(),
		},
		intent,
		{ expand },
	);
};

describe("a served KES 1,500 payment intent", () => {
	test("exposes latest_attempt with masked payer and next_action", async () => {
		const served = await servedWith("DARAJA");
		expect(served).toMatchObject({
			amount: 150_000,
			latest_attempt: {
				id: "pat_01a13180-f046-7ed4-968b-28aff8815cfd",
				object: "payment_attempt",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				payer: { type: "phone", display: "07••••0222" },
			},
			next_action: { type: "approve_on_phone" },
		});
		expect(served.attempts).toBeUndefined();
	});

	test("populates attempts when expand includes attempts", async () => {
		const served = await servedWith("DARAJA", ["attempts"]);
		expect(served.attempts).toHaveLength(1);
		expect(served.attempts?.[0]?.id).toBe(
			"pat_01a13180-f046-7ed4-968b-28aff8815cfd",
		);
	});
});
