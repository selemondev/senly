import { describe, expect, test } from "vitest";

import { processStkCallback } from "@/core/providers/daraja/process";
import { handlePaymentInitiation } from "@/core/queue/workers/worker";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { InternalAdapter } from "@/core/types/context";

const workerContext = {
	runtimeEvents: createRuntimeEvents(),
	options: {},
	logger: { debug() {}, info() {}, warn() {}, error() {} },
} as never;

const jobData = {
	payment_intent_id: "pi_1",
	phone_number: "254712345678",
	amount: 10_000,
	provider: "DARAJA",
	provider_account_id: "default",
};

const passThroughBreaker = {
	darajaFn: { fire: async (fn: () => Promise<unknown>) => fn() },
};

const ack = (n: number) => ({
	MerchantRequestID: `mr_${n}`,
	CheckoutRequestID: `ws_CO_${n}`,
	ResponseCode: "0",
	ResponseDescription: "Success. Request accepted for processing",
	CustomerMessage: "Success. Request accepted for processing",
});

const stkSuccessCallback = (n: number) => ({
	Body: {
		stkCallback: {
			MerchantRequestID: `mr_${n}`,
			CheckoutRequestID: `ws_CO_${n}`,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 100 },
					{ Name: "MpesaReceiptNumber", Value: "TJK1234ABC" },
					{ Name: "TransactionDate", Value: 20261105120000 },
					{ Name: "PhoneNumber", Value: 254712345678 },
				],
			},
		},
	},
});

const storedIntent = () => {
	const intent = {
		id: "pi_1",
		status: "PROCESSING",
		amount: 10_000,
		phone_number: "+254712345678",
		test_clock_id: null,
		provider_transaction_id: null as string | null,
		provider_metadata: {} as Record<string, unknown>,
	};
	const adapter = {
		findPaymentIntentById: async () => structuredClone(intent),
		updatePaymentIntent: async (_id: string, data: Record<string, unknown>) => {
			Object.assign(intent, data);
		},
		findPaymentIntentByProviderTransactionId: async (id: string) =>
			intent.provider_transaction_id === id ? structuredClone(intent) : null,
	};
	return { intent, adapter: adapter as unknown as InternalAdapter };
};

describe("status-check scheduling fails after the prompt was stored", () => {
	test("the success callback for the stored prompt still matches the intent", async () => {
		const { intent, adapter } = storedIntent();
		const queues = {
			payment: {
				add: async () => {
					throw new Error("Connection is closed.");
				},
			},
		};

		await handlePaymentInitiation(
			jobData as never,
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			() => ({ stkPush: async () => ack(1) }) as never,
		);

		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: { payment: { add: async () => ({}) } } as never,
			},
			stkSuccessCallback(1),
		);
		expect({
			stored: intent.provider_transaction_id,
			merchantRequestId: intent.provider_metadata.merchant_request_id,
			matched: callback.matched,
			rejection: callback.rejection,
		}).toEqual({
			stored: "ws_CO_1",
			merchantRequestId: "mr_1",
			matched: true,
			rejection: undefined,
		});
	});
});
