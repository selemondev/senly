import { ApiError, TestClocksDisabledError } from "@senly/errors";
import { UnrecoverableError } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import {
	handlePaymentInitiation,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { PaymentInitiationJobData } from "@/core/types/queues.interface";
import {
	createDarajaBreakers,
	darajaBreaker,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import {
	asInternalAdapter,
	fakeTransactionAdapter,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const workerContext = {
	runtimeEvents: createRuntimeEvents(),
	options: {},
	logger: console,
	adapter: fakeTransactionAdapter,
	paymentRegistry: createTestPaymentRegistry(),
} as never;

const CLOCK_ID = "clock_01923f3a-7c2e-7000-8000-0000000000c1";

const openBreakers = () => {
	const breakers = createDarajaBreakers();
	darajaBreaker(breakers).open();
	return breakers;
};

const makeIntentAdapter = (testClockId: string | null) => {
	const updates: Array<Record<string, unknown>> = [];
	const intent = {
		id: "pi_1",
		amount: 100,
		currency: "KES",
		status: "PROCESSING",
		phone_number: "254712345678",
		last_error: null,
		provider_metadata: {},
		provider_transaction_id: null,
		test_clock_id: testClockId,
	};
	return withInitiationClaim({
		updates,
		findPaymentIntentById: async () => structuredClone(intent),
		findTestClockById: async () => ({
			id: CLOCK_ID,
			frozen_time: 1_893_456_000,
		}),
		updatePaymentIntent: async (_id: string, data: Record<string, unknown>) => {
			updates.push(data);
			Object.assign(intent, data);
			return structuredClone(intent);
		},
	});
};

const makeRefundAdapter = (testClockId: string | null) => {
	const refundUpdates: Array<Record<string, unknown>> = [];
	const refund = {
		id: "ref_1",
		status: "PROCESSING",
		provider: "DARAJA",
		payment_intent_id: "pi_1",
		amount: 100,
		description: null,
		provider_metadata: {},
		test_clock_id: testClockId,
	};
	return {
		refundUpdates,
		findRefundById: async () => structuredClone(refund),
		lockRefund: async () => structuredClone(refund),
		findPaymentIntentById: async () => ({
			id: "pi_1",
			amount: 100,
			test_clock_id: testClockId,
		}),
		findPaymentIntentPayer: async () => null,
		findLatestPaymentAttempts: async () =>
			new Map([
				[
					"pi_1",
					{
						provider: "DARAJA",
						flow: "PUSH_PROMPT",
						provider_reference: "ws_CO_1",
						raw: { provider_receipt_number: "SIM0000001" },
						last_error: null,
					},
				],
			]),
		findTestClockById: async () => ({
			id: CLOCK_ID,
			frozen_time: 1_893_456_000,
		}),
		findRefundsByPaymentIntent: async () => [],
		sumReversedShillingsByPaymentIntent: async () => 0,
		updateRefund: async (_id: string, data: Record<string, unknown>) => {
			refundUpdates.push(data);
			Object.assign(refund, data);
			return structuredClone(refund);
		},
	};
};

const noLateCredits = partialFake<DBAdapter>({ findMany: async () => [] });
const db = partialFake<DBAdapter>({
	findMany: async () => [],
	transaction: async (fn) => fn(noLateCredits),
});

const initiationJob: PaymentInitiationJobData = {
	payment_intent_id: "pi_1",
	amount: 100,
	currency: "KES",
	provider: "DARAJA",
	provider_account_id: "600000",
};

const openInitiation = async (testClockId: string | null) => {
	const adapter = makeIntentAdapter(testClockId);
	const job = {
		...initiationJob,
		initiation_attempt: await adapter.openStkRound("pi_1"),
	};
	return { adapter, job };
};

const stkAccepted = {
	MerchantRequestID: "mr_1",
	CheckoutRequestID: "ws_CO_1",
	ResponseCode: "0",
	ResponseDescription: "Success",
	CustomerMessage: "Success",
};

const refusingClientFor = (testClockId: string | null) => {
	if (testClockId) throw new TestClocksDisabledError();
	throw new Error("a real-time row reached the clocked test");
};

describe("clocked rows and the shared Daraja circuit breaker", () => {
	test("a clocked STK push runs while the breaker is open", async () => {
		const stkPush = vi.fn(async () => stkAccepted);
		const { adapter, job } = await openInitiation(CLOCK_ID);

		await handlePaymentInitiation(
			job,
			workerContext,
			asInternalAdapter(adapter),
			{} as never,
			openBreakers(),
			testDarajaAdapterFor({ stkPush } as never),
		);

		expect(stkPush).toHaveBeenCalledTimes(1);
	});

	test("a real-time STK push is still held back by an open breaker", async () => {
		const stkPush = vi.fn(async () => stkAccepted);
		const { adapter, job } = await openInitiation(null);

		await expect(
			handlePaymentInitiation(
				job,
				workerContext,
				asInternalAdapter(adapter),
				{} as never,
				openBreakers(),
				testDarajaAdapterFor({ stkPush } as never),
			),
		).rejects.toMatchObject({ code: "EOPENBREAKER" });

		expect(stkPush).not.toHaveBeenCalled();
	});

	test("a clocked STK failure is not counted by the breaker", async () => {
		const breakers = createDarajaBreakers();
		const { adapter, job } = await openInitiation(CLOCK_ID);

		await expect(
			handlePaymentInitiation(
				job,
				workerContext,
				asInternalAdapter(adapter),
				{} as never,
				breakers,
				testDarajaAdapterFor({
					stkPush: async () => {
						throw new ApiError(
							"Insufficient funds.",
							"insufficient_funds",
							402,
						);
					},
				}),
			),
		).rejects.toBeInstanceOf(UnrecoverableError);
		expect(darajaBreaker(breakers).stats.fires).toBe(0);
		expect(darajaBreaker(breakers).stats.failures).toBe(0);
	});

	test("a clocked STK query runs while the breaker is open", async () => {
		const stkQuery = vi.fn(async () => ({
			ResponseCode: "0",
			ResultCode: "0",
			ResultDesc: "The service request is processed successfully.",
		}));
		const add = vi.fn(async () => ({}));

		await handlePaymentStatusCheck(
			{
				payment_intent_id: "pi_1",
				provider: "DARAJA",
				provider_account_id: "600000",
				provider_transaction_id: "ws_CO_1",
				attempt: 1,
				max_attempts: 3,
			} as never,
			workerContext,
			makeIntentAdapter(CLOCK_ID) as unknown as InternalAdapter,
			{ payment: { add } } as never,
			openBreakers(),
			testDarajaAdapterFor({ stkQuery } as never),
		);

		expect(stkQuery).toHaveBeenCalledTimes(1);
	});

	test("a clocked reversal runs while the breaker is open", async () => {
		const adapter = makeRefundAdapter(CLOCK_ID);
		const reversalRequest = vi.fn(async () => ({
			OriginatorConversationID: "oc_1",
			ConversationID: "c_1",
			ResponseCode: "0",
			ResponseDescription: "Accept the service request successfully.",
		}));

		await handleRefundInitiation(
			{ refund_id: "ref_1" } as never,
			{} as never,
			adapter as unknown as InternalAdapter,
			db as never,
			"2026-11-26",
			openBreakers(),
			testDarajaAdapterFor({ reversalRequest } as never),
		);

		expect(reversalRequest).toHaveBeenCalledTimes(1);
		expect(adapter.refundUpdates.at(-1)).toMatchObject({
			provider_reference: "oc_1",
		});
	});
});

describe("clocked rows in a process without test clocks", () => {
	const refusal = {
		message: new TestClocksDisabledError().message,
		errorCode: "TEST_CLOCKS_DISABLED",
	};

	test("payment initiation fails for good with the refusal's code", async () => {
		const adapter = makeIntentAdapter(CLOCK_ID);

		const failure = handlePaymentInitiation(
			initiationJob as never,
			workerContext,
			adapter as unknown as InternalAdapter,
			{} as never,
			createProviderCircuitBreakers(),
			refusingClientFor,
		);

		await expect(failure).rejects.toBeInstanceOf(UnrecoverableError);
		await expect(failure).rejects.toMatchObject(refusal);
		expect(adapter.updates).toEqual([]);
	});

	test("refund initiation fails for good with the refusal's code", async () => {
		const adapter = makeRefundAdapter(CLOCK_ID);

		const failure = handleRefundInitiation(
			{ refund_id: "ref_1" } as never,
			{} as never,
			adapter as unknown as InternalAdapter,
			db,
			"2026-11-26",
			createProviderCircuitBreakers(),
			refusingClientFor,
		);

		await expect(failure).rejects.toBeInstanceOf(UnrecoverableError);
		await expect(failure).rejects.toMatchObject(refusal);
		expect(adapter.refundUpdates).toEqual([]);
	});
});
