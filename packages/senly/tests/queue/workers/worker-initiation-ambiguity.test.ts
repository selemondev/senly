import { ApiError } from "@senly/errors";
import { RefundStatus } from "@senly/shared";
import { UnrecoverableError } from "bullmq";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
	createDarajaClient,
	DarajaProviderError,
} from "@/core/providers/daraja/client";
import {
	classifyProviderInitiationFailure,
	outcomeUnknownResolution,
} from "@/core/providers/daraja/initiation-outcome";
import { handlePaymentInitiation } from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import { createRuntimeEvents } from "@/core/runtime/events";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentInitiationJobData,
} from "@/core/types/queues.interface";
import {
	createDarajaRegistry,
	createPassThroughBreakers,
	createTestDarajaAdapter,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import {
	asInternalAdapter,
	fakeTransactionAdapter,
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const workerContext = partialFake<PaymentContext>({
	runtimeEvents: createRuntimeEvents(),
	options: {},
	logger: console,
	adapter: fakeTransactionAdapter,
	paymentRegistry: createTestPaymentRegistry(),
});

const emptyQueues = partialFake<InternalQueues>({});

describe("classifyProviderInitiationFailure", () => {
	test("an ApiError is a definitive provider rejection", () => {
		const error = new ApiError("Provider rejected", "INVALID_AMOUNT", 400);
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	test("a transport error is an ambiguous failure", () => {
		expect(
			classifyProviderInitiationFailure(new Error("fetch failed")),
		).toEqual({ kind: "ambiguous_transport_failure" });
		expect(
			classifyProviderInitiationFailure(new TypeError("socket hang up")),
		).toEqual({ kind: "ambiguous_transport_failure" });
	});

	test("the reconciliation marker forbids automatic retry", () => {
		expect(outcomeUnknownResolution.safe_to_retry).toBe(false);
		expect(outcomeUnknownResolution.action).toBe("reconcile");
	});
});

describe("handlePaymentInitiation ambiguity", () => {
	const makeAdapter = () => {
		const updates: IntentPatch[] = [];
		const intent = {
			id: "pi_1",
			status: "PROCESSING",
			amount: 100,
			currency: "KES",
			phone_number: "254712345678",
			provider_metadata: {},
			provider_transaction_id: null,
			last_error: null,
		};
		return withInitiationClaim({
			updates,
			findPaymentIntentById: async () => structuredClone(intent),
			updatePaymentIntent: async (_id: string, data: IntentPatch) => {
				updates.push(data);
				Object.assign(intent, data);
				return structuredClone(intent);
			},
		});
	};

	const baseJobData: PaymentInitiationJobData = {
		payment_intent_id: "pi_1",
		amount: 100,
		currency: "KES",
		provider: "DARAJA",
		provider_account_id: "600000",
	};

	const openRound = async (adapter: {
		openStkRound: (id: string) => Promise<string>;
	}): Promise<PaymentInitiationJobData> => ({
		...baseJobData,
		initiation_attempt: await adapter.openStkRound("pi_1"),
	});

	const passThroughBreaker = createPassThroughBreakers();

	test("ambiguous transport failure records unknown and does not rethrow", async () => {
		const adapter = makeAdapter();
		const jobData = await openRound(adapter);
		const darajaClient = {
			stkPush: async () => {
				throw new TypeError("socket hang up");
			},
		};

		await handlePaymentInitiation(
			jobData,
			workerContext,
			asInternalAdapter(adapter),
			emptyQueues,
			passThroughBreaker,
			testDarajaAdapterFor(darajaClient),
		);

		expect(adapter.updates).toEqual([]);
		expect(adapter.paymentAttempts.at(-1)!.last_error).toEqual({
			type: "provider_error",
			code: "provider_outcome_unknown",
			message:
				"M-PESA did not confirm whether it received the payment request.",
			action:
				"Wait for the payment to settle: a callback for the prompt is verified with an STK query, and without one the payment fails after 5 minutes. Do not send another request until then.",
			agent: {
				retry: "none",
				needs_customer: false,
				instruction:
					"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.",
			},
			url: "https://senly.dev/docs/errors/provider-outcome-unknown",
			provider_code: null,
			timestamp: expect.any(String),
		});
		expect(
			adapter.paymentAttempts.map((attempt) => [attempt.id, attempt.status]),
		).toEqual([["pat_1", "OUTCOME_UNKNOWN"]]);
	});

	test("definitive provider rejection still rethrows", async () => {
		const adapter = makeAdapter();
		const jobData = await openRound(adapter);
		const darajaClient = {
			stkPush: async () => {
				throw new ApiError("Insufficient funds.", "insufficient_funds", 402);
			},
		};

		await expect(
			handlePaymentInitiation(
				jobData,
				workerContext,
				asInternalAdapter(adapter),
				emptyQueues,
				passThroughBreaker,
				testDarajaAdapterFor(darajaClient),
			),
		).rejects.toBeInstanceOf(UnrecoverableError);
	});

	test("a Daraja rejection stores the registry error with the raw Daraja code", async () => {
		const adapter = makeAdapter();
		const jobData = await openRound(adapter);
		const darajaClient = {
			stkPush: async () =>
				DarajaProviderError(
					"400.002.02",
					400,
					"Bad Request - Invalid PhoneNumber",
				),
		};

		await expect(
			handlePaymentInitiation(
				jobData,
				workerContext,
				asInternalAdapter(adapter),
				emptyQueues,
				passThroughBreaker,
				testDarajaAdapterFor(darajaClient),
			),
		).rejects.toBeInstanceOf(UnrecoverableError);

		expect(adapter.paymentAttempts.at(-1)!.last_error).toMatchObject({
			type: "invalid_request_error",
			code: "invalid_phone_number",
			message: "M-PESA rejected the phone number.",
			provider_code: "400.002.02",
		});
		expect(
			JSON.stringify(
				adapter.paymentAttempts.map(({ last_error, raw }) => ({
					last_error,
					raw,
				})),
			),
		).not.toContain("Invalid PhoneNumber");
	});

	describe("with an unreadable STK push acknowledgement", () => {
		afterEach(() => {
			vi.unstubAllEnvs();
		});

		test.each([
			["an HTML 200", "<html><body>Maintenance</body></html>"],
			[
				"JSON without CheckoutRequestID",
				{ ResponseCode: "0", MerchantRequestID: "mr_1" },
			],
		])("%s stores no ids and schedules no status check", async (_, data) => {
			stubDarajaCollectEnv("174379");
			const adapter = makeAdapter();
			const jobData = await openRound(adapter);
			const queueAccess: PropertyKey[] = [];
			const queues = partialFake<InternalQueues>(
				new Proxy(
					{},
					{
						get: (_target, key) => {
							queueAccess.push(key);
							return undefined;
						},
					},
				),
			);
			const fetch = async () => ({
				data,
				error: null,
			});
			const darajaClient = createDarajaClient({
				baseURL: "https://acme.test/api/billing",
				fetch,
			});

			await handlePaymentInitiation(
				jobData,
				workerContext,
				asInternalAdapter(adapter),
				queues,
				passThroughBreaker,
				testDarajaAdapterFor(darajaClient),
			);

			expect(queueAccess).toEqual([]);
			expect(adapter.updates).toEqual([]);
			expect(adapter.paymentAttempts.at(-1)!.raw).not.toHaveProperty(
				"checkout_request_id",
			);
			expect(adapter.paymentAttempts.at(-1)!.last_error).toMatchObject({
				code: "provider_outcome_unknown",
			});
			expect(
				adapter.paymentAttempts.map((attempt) => [
					attempt.status,
					attempt.provider_reference,
				]),
			).toEqual([["OUTCOME_UNKNOWN", null]]);
		});
	});
});

describe("handleRefundInitiation ambiguity", () => {
	type RefundPatch = Parameters<InternalAdapter["updateRefund"]>[1];

	const makeAdapter = () => {
		const refundUpdates: RefundPatch[] = [];
		const refund = {
			id: "ref_1",
			status: RefundStatus.PROCESSING,
			provider: "DARAJA",
			payment_intent_id: "pi_1",
			amount: 100,
			description: null,
			provider_metadata: {},
		};
		const adapter = partialFake<InternalAdapter>({
			findRefundById: async () => structuredClone(refund),
			lockRefund: async () => structuredClone(refund),
			findPaymentIntentById: async () => ({
				id: "pi_1",
				amount: 100,
			}),
			findPaymentIntentPayer: async () => null,
			findLatestPaymentAttempts: async () =>
				new Map([
					[
						"pi_1",
						partialFake<PaymentAttemptRecord>({
							provider: "DARAJA",
							flow: "PUSH_PROMPT",
							provider_reference: "ws_CO_1",
							raw: { provider_receipt_number: "RCP0000001" },
							last_error: null,
						}),
					],
				]),
			findRefundsByPaymentIntent: async () => [],
			sumReversedShillingsByPaymentIntent: async () => 0,
			updateRefund: async (_id: string, data: RefundPatch) => {
				refundUpdates.push(data);
				Object.assign(refund, data);
				return structuredClone(refund);
			},
			updateRefundStatusIfCurrent: async () => null,
		});
		return { adapter, refundUpdates };
	};
	const noLateCredits = partialFake<DBAdapter>({ findMany: async () => [] });
	const db = partialFake<DBAdapter>({
		findMany: async () => [],
		transaction: async (fn) => fn(noLateCredits),
	});

	test("ambiguous transport failure records unknown and does not rethrow", async () => {
		const { adapter, refundUpdates } = makeAdapter();
		const paymentRegistry = createDarajaRegistry(
			createTestDarajaAdapter({
				reversalRequest: async () => {
					throw new TypeError("socket hang up");
				},
			}),
		);

		await handleRefundInitiation(
			{
				refund_id: "ref_1",
				provider: "DARAJA",
				provider_account_id: "600000",
			},
			partialFake<PaymentContext>({ paymentRegistry }),
			adapter,
			db,
			"2026-11-26",
			createPassThroughBreakers(),
			testDarajaAdapterFor({}),
		);

		const [claim, outcome] = refundUpdates;
		expect(refundUpdates).toHaveLength(2);
		expect(claim!.provider_metadata).toMatchObject({
			reversal_requested_at_ms: expect.any(Number),
		});
		expect(outcome!.provider_metadata).toMatchObject({
			initiation_outcome: "unknown",
			reversal_requested_at_ms: expect.any(Number),
		});
		expect(outcome!.last_error).toMatchObject({
			type: "provider_error",
			code: "reversal_outcome_unknown",
			provider_code: null,
			timestamp: expect.any(String),
		});
		expect(outcome).not.toHaveProperty("failure_reason");
	});
});
