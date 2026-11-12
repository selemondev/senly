import { describe, expect, test } from "vitest";

import { resolveReversalTransactionId } from "@/core/payments/stk-receipt";
import type { DBAdapter } from "@/core/types/db/adapter";

const unclaimedReceipt = {
	id: "1",
	provider_transaction_id: "UK31H2",
	normalized_payer_phone_number: "254712345678",
	payer_phone_number_is_masked: false,
	matched_invoice_id: null,
	payment_intent_id: null,
	raw_payload: null,
};

const context = {
	internalAdapter: {
		findPaymentIntentsByInvoice: async () => [],
		findUnclaimedPaymentReceipts: async () => [unclaimedReceipt],
	},
	internalQueues: {},
};

describe("matching a pulled receipt to an intent stored with a phone number that no longer parses", () => {
	test("the intent does not match the receipt and nothing throws", async () => {
		const intent = {
			id: "pi_01923f3a-7c2e-7000-8000-000000000001",
			amount: 10_000,
			phone_number: "+254202345678",
			invoice_id: null,
			subscription_id: null,
			provider_transaction_id: "ws_CO_1",
			provider_metadata: { checkout_request_id: "ws_CO_1" },
			created_at: 1_900_000_000,
			completed_at: null,
		};

		const resolved = await resolveReversalTransactionId(
			// SAFETY: the resolver reads only these two adapters, and only the methods faked here.
			context as unknown as Parameters<typeof resolveReversalTransactionId>[0],
			// SAFETY: the claim never reaches the adapter because no receipt matches.
			{} as DBAdapter,
			intent,
			{ apiVersion: "2026-08-27" },
		);

		expect(resolved).toBeNull();
	});
});
