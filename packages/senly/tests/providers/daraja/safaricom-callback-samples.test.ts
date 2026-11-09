import { describe, expect, test, vi } from "vitest";

import { processDarajaCallback } from "@/core/providers/daraja/process";

const stkSuccessWithBalanceItem = {
	Body: {
		stkCallback: {
			MerchantRequestID: "21605-295434-4",
			CheckoutRequestID: "ws_CO_04112017184930742",
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 1 },
					{ Name: "MpesaReceiptNumber", Value: "LK451H35OP" },
					{ Name: "Balance" },
					{ Name: "TransactionDate", Value: 20171104184944 },
					{ Name: "PhoneNumber", Value: 254706506361 },
				],
			},
		},
	},
};

const documentedReversalSuccess = {
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: "dad6-4c34-8787-c8cb963a496d1268232",
		ConversationID: "AG_20211114_201018edbbf9f1582eaa",
		TransactionID: "SKE52PAWR9",
		ResultParameters: {
			ResultParameter: [
				{
					Key: "DebitAccountBalance",
					Value: "Utility Account|KES|7722179.62|7722179.62|0.00|0.00",
				},
				{ Key: "Amount", Value: 1.0 },
				{ Key: "TransCompletedTime", Value: 20211114132711 },
				{ Key: "OriginalTransactionID", Value: "SKC82PACB8" },
				{ Key: "Charge", Value: 0.0 },
				{
					Key: "CreditPartyPublicName",
					Value: "254705912645 - NICHOLAS JOHN SONGOK",
				},
				{
					Key: "DebitPartyPublicName",
					Value: "600992 - Safaricom Daraja 992",
				},
			],
		},
		ReferenceData: {
			ReferenceItem: {
				Key: "QueueTimeoutURL",
				Value:
					"https://internalsandbox.safaricom.co.ke/mpesa/reversalresults/v1/submit",
			},
		},
	},
};

const queues = () => ({
	payment: {
		add: vi.fn(async () => ({ id: "job_1" })),
		getJob: vi.fn(async () => null),
	},
});

describe("Safaricom callback samples", () => {
	test("a successful STK callback carrying a Balance item without a Value is matched with its amount and receipt", async () => {
		const internalQueues = queues();
		const context = {
			internalAdapter: {
				findPaymentIntentByProviderTransactionId: vi.fn(async () => ({
					id: "pi_1",
					phone_number: "+254706506361",
					provider_metadata: { merchant_request_id: "21605-295434-4" },
				})),
			},
			internalQueues,
			options: {},
		};

		await expect(
			processDarajaCallback(
				// SAFETY: the STK path reads only these context members.
				context as never,
				stkSuccessWithBalanceItem,
			),
		).resolves.toMatchObject({
			kind: "stk",
			matched: true,
			payment_intent_id: "pi_1",
			callback: { amount: 100, provider_receipt_number: "LK451H35OP" },
		});
	});

	test("Safaricom's documented successful reversal Result is matched to its refund", async () => {
		const internalQueues = queues();
		const context = {
			internalAdapter: {
				findRefundByProviderReference: vi.fn(async () => ({
					id: "re_1",
					provider_metadata: {},
				})),
				findRefundById: vi.fn(async () => null),
			},
			internalQueues,
			options: { redis: { get: vi.fn(async () => null) } },
		};

		await expect(
			processDarajaCallback(
				// SAFETY: the reversal path reads only these context members.
				context as never,
				documentedReversalSuccess,
			),
		).resolves.toMatchObject({
			kind: "reversal",
			matched: true,
			refund_id: "re_1",
			result: { amount: 100 },
		});
	});
});
