import { describe, expect, test, vi } from "vitest";

import { processDarajaCallback } from "@/core/providers/daraja/process";

const PROMPT_SENT_AT = new Date("2026-10-31T16:20:31.000Z");

describe("STK callback processing", () => {
	test("returns when the matched payment's prompt went out", async () => {
		const attempt = {
			id: "pat_1",
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			flow: "PUSH_PROMPT",
			provider_reference: "ws_CO_1",
			payer_identifier: null,
			raw: { merchant_request_id: "mr_1" },
			last_error: null,
			sent_at: PROMPT_SENT_AT,
		};
		const internalAdapter = {
			findPaymentAttemptByProviderReference: vi.fn(async () => attempt),
			findLatestPaymentAttempts: vi.fn(
				async (ids: string[]) => new Map(ids.map((id) => [id, attempt])),
			),
			findPaymentIntentPayer: vi.fn(async () => null),
			findPaymentIntentById: vi.fn(async () => ({ id: "pi_1" })),
		};
		const add = vi.fn(async () => ({ id: "job_1" }));

		const context = {
			internalAdapter,
			internalQueues: { payment: { add } },
			options: {},
		};
		const result = await processDarajaCallback(
			// SAFETY: the STK path reads only these context members.
			context as never,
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
			sent_at: PROMPT_SENT_AT,
		});
	});
});
