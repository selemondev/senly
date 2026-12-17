import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createDarajaClient } from "@/core/providers/daraja/client";
import { processStkCallback } from "@/core/providers/daraja/process";
import { handlePaymentInitiation } from "@/core/queue/workers/payments";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type {
	InternalQueues,
	PaymentInitiationJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	createTestDarajaAdapter,
	shutdownBreakers,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import {
	asInternalAdapter,
	type ClaimStore,
	fakeTransactionAdapter,
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const workerContext = partialFake<PaymentContext>({
	runtimeEvents: createRuntimeEvents(),
	options: {},
	logger: { info() {}, warn() {}, error() {} },
	adapter: fakeTransactionAdapter,
	paymentRegistry: createTestPaymentRegistry(),
});

const jobFor = (initiationAttempt: string): PaymentInitiationJobData => ({
	payment_intent_id: "pi_1",
	amount: 10_000,
	currency: "KES",
	provider: "DARAJA",
	provider_account_id: "default",
	initiation_attempt: initiationAttempt,
});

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

type UnconfirmedIntent = {
	id: string;
	status: string;
	amount: number;
	currency: string;
	phone_number: string;
	test_clock_id: null;
	created_at: number;
	last_error: null;
	provider_transaction_id: string | null;
	provider_metadata: Record<string, string | number | boolean | null> | null;
};

const unconfirmedIntent = (
	id: string,
	phone = "+254712345678",
): UnconfirmedIntent => ({
	id,
	status: "PROCESSING",
	amount: 10_000,
	currency: "KES",
	phone_number: phone,
	test_clock_id: null,
	created_at: Math.floor(Date.now() / 1000),
	last_error: null,
	provider_transaction_id: null,
	provider_metadata: {},
});

const intentStore = (intents: UnconfirmedIntent[]) =>
	withInitiationClaim({
		findPaymentIntentById: async (id: string) =>
			structuredClone(intents.find((intent) => intent.id === id) ?? null),
		updatePaymentIntent: async (id: string, data: IntentPatch) => {
			const intent = intents.find((row) => row.id === id);
			Object.assign(intent ?? {}, data);
			return structuredClone(intent);
		},
		findPaymentIntentByProviderTransactionId: async (reference: string) =>
			structuredClone(
				intents.find(
					(intent) => intent.provider_transaction_id === reference,
				) ?? null,
			),
		findPaymentIntentsAwaitingStkResult: async () => structuredClone(intents),
	});

interface RecordedPaymentJobData {
	payment_intent_id?: string;
	provider_transaction_id?: string;
	verify_with_provider?: boolean;
}

interface RecordedPaymentJob {
	type: string;
	data: RecordedPaymentJobData;
}

const recordingQueues = () => {
	const added: RecordedPaymentJob[] = [];
	return {
		added,
		queues: partialFake<InternalQueues>({
			payment: {
				add: async (_name: string, job: RecordedPaymentJob) => {
					added.push(job);
					return {};
				},
			},
		}),
	};
};

describe("STK push that outlives the circuit-breaker timeout", () => {
	test("the prompt Daraja accepted can still be settled", async () => {
		const intent = unconfirmedIntent("pi_1");
		const adapter = intentStore([intent]);
		const round = await adapter.openStkRound("pi_1");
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
			jobFor(round),
			workerContext,
			asInternalAdapter(adapter),
			queues,
			breakers,
			testDarajaAdapterFor(client),
		);
		expect(
			adapter.paymentAttempts.map((attempt) => [
				attempt.status,
				attempt.provider_reference,
			]),
		).toEqual([["OUTCOME_UNKNOWN", null]]);

		gate.resolve();
		await Promise.all(answers);
		shutdownBreakers(breakers);

		const settlement = recordingQueues();
		const callback = await processStkCallback(
			{
				internalAdapter: asInternalAdapter(adapter),
				internalQueues: settlement.queues,
				options: partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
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
	const callbackContext = (adapter: ClaimStore) => {
		const { added, queues } = recordingQueues();
		return {
			added,
			context: {
				internalAdapter: asInternalAdapter(adapter),
				internalQueues: queues,
				options: partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
			},
		};
	};

	const sendPrompts = async (intents: UnconfirmedIntent[]) => {
		const adapter = intentStore(intents);
		for (const intent of intents) {
			const round = await adapter.openStkRound(intent.id);
			await adapter.claimPaymentInitiationAttempt(intent.id, round);
		}
		return adapter;
	};

	test("is matched to the one unconfirmed intent with the same phone and amount, then verified", async () => {
		const { added, context } = callbackContext(
			await sendPrompts([
				unconfirmedIntent("pi_other", "+254700000001"),
				unconfirmedIntent("pi_1"),
			]),
		);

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
		};
		const adapter = intentStore([earlier]);
		const sentAt = new Date("2026-11-05T12:00:00.000Z");
		const first = await adapter.openStkRound("pi_1");
		await adapter.updatePaymentAttemptStatusIfCurrent(first, ["STARTED"], {
			status: "SUPERSEDED",
			provider_reference: "ws_CO_9",
			sent_at: sentAt,
		});
		const second = await adapter.openStkRound("pi_1");
		await adapter.updatePaymentAttemptStatusIfCurrent(second, ["STARTED"], {
			status: "FAILED",
			provider_reference: "ws_CO_10",
			sent_at: sentAt,
		});
		const { context } = callbackContext(adapter);

		const result = await processStkCallback(context, stkSuccessCallback(9));

		expect([result.matched, result.payment_intent_id]).toEqual([true, "pi_1"]);
	});

	test("is not matched when two unconfirmed intents share the phone and amount", async () => {
		const { added, context } = callbackContext(
			await sendPrompts([unconfirmedIntent("pi_1"), unconfirmedIntent("pi_2")]),
		);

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
		const fetch = async (path: string, init: { body: string }) => {
			if (path.includes("stkpush")) pushes.push(JSON.parse(init.body));
			return { data: null, error: { status: 504, statusText: "Gateway" } };
		};
		const client = createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch,
		});
		const adapter = intentStore([unconfirmedIntent("pi_1")]);
		const round = await adapter.openStkRound("pi_1");

		for (let attempt = 0; attempt < 3; attempt += 1) {
			try {
				await handlePaymentInitiation(
					jobFor(round),
					workerContext,
					asInternalAdapter(adapter),
					partialFake<InternalQueues>({}),
					createPassThroughBreakers(),
					testDarajaAdapterFor(client),
				);
				break;
			} catch {}
		}

		expect(pushes).toHaveLength(1);
	});
});
