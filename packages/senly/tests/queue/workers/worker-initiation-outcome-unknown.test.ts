import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createDarajaClient } from "@/core/providers/daraja/client";
import { processStkCallback } from "@/core/providers/daraja/process";
import { handlePaymentInitiation } from "@/core/queue/workers/worker";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { InternalAdapter } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { $fetch } from "@/core/utils/fetch";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	createTestDarajaAdapter,
	shutdownBreakers,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { withInitiationClaim } from "@/test-support/initiation-claim";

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
	initiation_attempt: "attempt_1",
};

const ack = (n: number) => ({
	MerchantRequestID: `mr_${n}`,
	CheckoutRequestID: `ws_CO_${n}`,
	ResponseCode: "0",
	ResponseDescription: "Success. Request accepted for processing",
	CustomerMessage: "Success. Request accepted for processing",
});

const stkSuccessCallback = (n: number, phone = 254712345678) => ({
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
					{ Name: "PhoneNumber", Value: phone },
				],
			},
		},
	},
});

const unconfirmedIntent = (id: string, phone = "+254712345678") => ({
	id,
	status: "PROCESSING",
	amount: 10_000,
	phone_number: phone,
	test_clock_id: null,
	provider_transaction_id: null as string | null,
	provider_metadata: {
		initiation_attempt: "attempt_1",
		initiation_sent_attempt: "attempt_1",
		initiation_outcome: "unknown",
	} as Record<string, unknown>,
});

const recordingQueues = () => {
	const added: Array<{ type: string; data: Record<string, unknown> }> = [];
	return {
		added,
		queues: {
			payment: {
				add: async (
					_name: string,
					job: { type: string; data: Record<string, unknown> },
				) => {
					added.push(job);
					return {};
				},
			},
		},
	};
};

describe("STK push that outlives the circuit-breaker timeout", () => {
	test("the prompt Daraja accepted can still be settled", async () => {
		const intent = {
			...unconfirmedIntent("pi_1"),
			provider_metadata: { initiation_attempt: "attempt_1" },
		};
		const adapter = {
			findPaymentIntentById: async () => structuredClone(intent),
			updatePaymentIntent: async (
				_id: string,
				data: Record<string, unknown>,
			) => {
				Object.assign(intent, data);
			},
			findPaymentIntentByProviderTransactionId: async (id: string) =>
				intent.provider_transaction_id === id ? structuredClone(intent) : null,
			findPaymentAttemptByProviderReference: async () => null,
			findPaymentIntentsAwaitingStkResult: async () => [
				structuredClone(intent),
			],
		};
		const gate = Promise.withResolvers<void>();
		const answers: Array<Promise<unknown>> = [];
		const client = {
			stkPush: () => {
				const answer = gate.promise.then(() => ack(1));
				answers.push(answer);
				return answer;
			},
		};
		const { added, queues } = recordingQueues();
		const breakers = createProviderCircuitBreakers(
			new ProviderRegistry(null, {
				settings: { timeoutMs: { "collect.send": 20 } },
			}).register(createTestDarajaAdapter(client)),
		);

		await handlePaymentInitiation(
			jobData as never,
			workerContext,
			withInitiationClaim(adapter) as unknown as InternalAdapter,
			queues as never,
			breakers,
			testDarajaAdapterFor(client),
		);
		expect(intent.provider_metadata).toMatchObject({
			initiation_outcome: "unknown",
		});

		gate.resolve();
		await Promise.all(answers);
		shutdownBreakers(breakers);

		const settlement = recordingQueues();
		// SAFETY: STK callback processing reads only payment.add from the queues and version from the options.
		const callback = await processStkCallback(
			{
				internalAdapter: adapter as unknown as InternalAdapter,
				internalQueues: settlement.queues as never,
				options: { version: DEFAULT_VERSION } as SenlyOptions,
			},
			stkSuccessCallback(1),
		);

		expect({
			pushes: answers.length,
			recordedReference: intent.provider_transaction_id,
			initiationJobs: added.map((job) => job.type),
			callbackMatched: callback.matched,
			settles: settlement.added.map((job) => [
				job.type,
				job.data.payment_intent_id,
				job.data.provider_transaction_id,
			]),
		}).toEqual({
			pushes: 1,
			recordedReference: null,
			initiationJobs: [],
			callbackMatched: true,
			settles: [["callback", "pi_1", "ws_CO_1"]],
		});
	});
});

describe("STK callback for a CheckoutRequestID Senly never stored", () => {
	const callbackContext = (
		candidates: Array<ReturnType<typeof unconfirmedIntent>>,
	) => {
		const { added, queues } = recordingQueues();
		const internalAdapter = {
			findPaymentIntentByProviderTransactionId: async () => null,
			findPaymentAttemptByProviderReference: async () => null,
			findPaymentIntentsAwaitingStkResult: async () => candidates,
		};
		return {
			added,
			context: {
				internalAdapter: internalAdapter as unknown as InternalAdapter,
				internalQueues: queues as never,
				options: { version: DEFAULT_VERSION } as SenlyOptions,
			},
		};
	};

	test("is matched to the one unconfirmed intent with the same phone and amount, then verified", async () => {
		const { added, context } = callbackContext([
			unconfirmedIntent("pi_other", "+254700000001"),
			unconfirmedIntent("pi_1"),
		]);

		const result = await processStkCallback(context, stkSuccessCallback(9));

		expect({
			matched: result.matched,
			paymentIntentId: result.payment_intent_id,
			queued: added.map((job) => ({
				type: job.type,
				payment_intent_id: job.data.payment_intent_id,
				provider_transaction_id: job.data.provider_transaction_id,
				verify_with_provider: job.data.verify_with_provider,
			})),
		}).toEqual({
			matched: true,
			paymentIntentId: "pi_1",
			queued: [
				{
					type: "callback",
					payment_intent_id: "pi_1",
					provider_transaction_id: "ws_CO_9",
					verify_with_provider: true,
				},
			],
		});
	});

	test("is matched to the intent that carries it as an earlier attempt's reference", async () => {
		const earlier = {
			...unconfirmedIntent("pi_1"),
			status: "FAILED",
			provider_transaction_id: "ws_CO_10",
			provider_metadata: {
				initiation_attempt: "attempt_2",
				prompt_attempt: "attempt_2",
				prompt_sent_at: "2026-11-05T12:00:00.000Z",
				earlier_checkout_request_ids: ["ws_CO_9"],
			},
		};
		const { context } = callbackContext([earlier]);

		const result = await processStkCallback(context, stkSuccessCallback(9));

		expect([result.matched, result.payment_intent_id]).toEqual([true, "pi_1"]);
	});

	test("is not matched when two unconfirmed intents share the phone and amount", async () => {
		const { added, context } = callbackContext([
			unconfirmedIntent("pi_1"),
			unconfirmedIntent("pi_2"),
		]);

		const result = await processStkCallback(context, stkSuccessCallback(9));

		expect({
			matched: result.matched,
			rejection: result.rejection,
			queued: added.length,
		}).toEqual({
			matched: false,
			rejection: "unknown_checkout_request",
			queued: 0,
		});
	});
});

describe("STK push answered by a gateway 5xx", () => {
	beforeEach(() => {
		stubDarajaCollectEnv("174379");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("BullMQ retries of one initiation job send exactly one STK push", async () => {
		const pushes: unknown[] = [];
		const fetch = (async (path: string, init: { body: string }) => {
			if (path.includes("stkpush")) pushes.push(JSON.parse(init.body));
			return { data: null, error: { status: 504, statusText: "Gateway" } };
		}) as unknown as typeof $fetch;
		const client = createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch,
		});
		const intent = {
			...unconfirmedIntent("pi_1"),
			provider_metadata: { initiation_attempt: "attempt_1" },
		};
		const adapter = {
			findPaymentIntentById: async () => structuredClone(intent),
			updatePaymentIntent: async (
				_id: string,
				data: Record<string, unknown>,
			) => {
				Object.assign(intent, data);
			},
		};

		for (let attempt = 0; attempt < 3; attempt += 1) {
			try {
				await handlePaymentInitiation(
					jobData as never,
					workerContext,
					withInitiationClaim(adapter) as unknown as InternalAdapter,
					{} as never,
					createPassThroughBreakers(),
					testDarajaAdapterFor(client),
				);
				break;
			} catch {}
		}

		expect(pushes).toHaveLength(1);
	});
});
