import { Currency, PaymentIntentStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { paymentIntentResponse } from "@/core/db/adapters/internal/responses/billing";
import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentAttemptRecord } from "@/core/types/context";
import type { DbPaymentIntent } from "@/core/types/db/schema/db";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const INTENT_ID = "pi_01a13180-f046-7ed4-968b-28aff8815cfc";

const row = partialFake<DbPaymentIntent>({
	id: "01a13180-f046-7ed4-968b-28aff8815cfc",
	customer_id: "01a13180-f046-7ed4-968b-28aff8815cfb",
	amount: 150_000,
	currency: Currency.KES,
	status: PaymentIntentStatus.PROCESSING,
	metadata: {},
	created_at: new Date("2026-11-26T12:00:00.000Z"),
});

const pending = partialFake<PaymentAttemptRecord>({
	id: "pat_01a13180-f046-7ed4-968b-28aff8815cfd",
	payment_intent_id: INTENT_ID,
	status: "PENDING",
	provider: "DARAJA",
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
	payer_identifier: "254711000222",
	next_action: { type: "approve_on_phone" },
	last_error: null,
	receipt_id: null,
	expires_at: new Date("2026-11-26T12:05:00.000Z"),
	created_at: new Date("2026-11-26T12:00:00.000Z"),
});

const servedWith = (stored: PaymentAttemptRecord, expand?: readonly string[]) =>
	servePaymentIntent<PaymentIntentResponse>(
		{
			internalAdapter: {
				findLatestPaymentAttempts: async () => new Map([[INTENT_ID, stored]]),
				listPaymentAttemptsForIntents: async () =>
					new Map([[INTENT_ID, [stored]]]),
			},
			paymentRegistry: createTestPaymentRegistry(),
		},
		paymentIntentResponse(row, pending),
		{ expand },
	);

describe("a served KES 1,500 payment intent", () => {
	test("exposes latest_attempt with masked payer and next_action", async () => {
		const served = await servedWith(pending);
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
		const served = await servedWith(pending, ["attempts"]);
		expect(served.attempts).toHaveLength(1);
		expect(served.attempts?.[0]?.id).toBe(
			"pat_01a13180-f046-7ed4-968b-28aff8815cfd",
		);
	});

	test("keeps the attempt its PROCESSING status was read with when the attempt fails after that read", async () => {
		const served = await servedWith({ ...pending, status: "FAILED" });
		expect(served).toMatchObject({
			status: PaymentIntentStatus.PROCESSING,
			latest_attempt: { status: "PENDING" },
			next_action: { type: "approve_on_phone" },
		});
	});
});
