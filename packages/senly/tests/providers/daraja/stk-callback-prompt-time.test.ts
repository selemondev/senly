import { describe, expect, test, vi } from "vitest";

import { processDarajaCallback } from "@/core/providers/daraja/process";

const PROMPT_SENT_AT = "2026-10-31T16:20:31.000Z";

describe("STK callback processing", () => {
	test("returns when the matched payment's prompt went out", async () => {
		const internalAdapter = {
			findPaymentIntentByProviderTransactionId: vi.fn(async () => ({
				id: "pi_1",
				provider_metadata: {
					merchant_request_id: "mr_1",
					prompt_sent_at: PROMPT_SENT_AT,
				},
			})),
		};
		const add = vi.fn(async () => ({ id: "job_1" }));

		const result = await processDarajaCallback(
			{
				internalAdapter,
				internalQueues: { payment: { add } },
				options: {},
			} as never,
			{
				Body: {
					stkCallback: {
						MerchantRequestID: "mr_1",
						CheckoutRequestID: "ws_CO_1",
						ResultCode: 1032,
						ResultDesc: "Request cancelled by user",
					},
				},
			},
		);

		expect(result).toMatchObject({
			kind: "stk",
			matched: true,
			payment_intent_id: "pi_1",
			prompt_sent_at: PROMPT_SENT_AT,
		});
	});
});
