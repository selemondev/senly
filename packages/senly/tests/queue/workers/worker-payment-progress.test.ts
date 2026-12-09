import { ApiError } from "@senly/errors";
import { UnrecoverableError } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import {
	handlePaymentInitiation,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { PaymentInitiationJobData } from "@/core/types/queues.interface";
import {
	createPassThroughBreakers,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import {
	asInternalAdapter,
	fakeTransactionAdapter,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const PHONE = "254712343813";
const CHECKOUT_REQUEST_ID = "ws_CO_31102026162045123456789";

const makeContext = () => {
	const runtimeEvents = createRuntimeEvents();
	const events: SenlyRuntimeEvent[] = [];
	runtimeEvents.subscribe((event) => events.push(event));
	const context = {
		appName: "Acme",
		baseURL: "http://localhost:3000",
		tunnelURL: "",
		version: "0.0.0-test",
		options: {},
		logger: console,
		runtimeEvents,
		adapter: fakeTransactionAdapter,
		paymentRegistry: createTestPaymentRegistry(),
	};
	return { context, events };
};

const makeAdapter = () => {
	const updates: Array<Record<string, unknown>> = [];
	const intent = {
		id: "pi_1",
		amount: 100,
		currency: "KES",
		status: "PROCESSING",
		phone_number: PHONE,
		provider_metadata: {},
		provider_transaction_id: CHECKOUT_REQUEST_ID,
		test_clock_id: null,
		last_error: null,
	};
	return withInitiationClaim({
		updates,
		findPaymentIntentById: async () => structuredClone(intent),
		findQueueDownStkCallbackReceipts: async () => [],
		updatePaymentIntent: async (_id: string, data: Record<string, unknown>) => {
			updates.push(data);
			Object.assign(intent, data);
			return structuredClone(intent);
		},
	});
};

const initiationJob: PaymentInitiationJobData = {
	payment_intent_id: "pi_1",
	amount: 100,
	currency: "KES",
	provider: "DARAJA",
	provider_account_id: "600000",
};

const passThroughBreaker = createPassThroughBreakers();

const runInitiation = async (stkPush: () => Promise<unknown>) => {
	const { context, events } = makeContext();
	const adapter = makeAdapter();
	const add = vi.fn(async () => ({}));
	const outcome = await handlePaymentInitiation(
		{
			...initiationJob,
			initiation_attempt: await adapter.openStkRound("pi_1"),
		},
		context as never,
		asInternalAdapter(adapter),
		{ payment: { add } } as never,
		passThroughBreaker as never,
		testDarajaAdapterFor({ stkPush } as never),
	).catch((error: unknown) => error);
	return { events, adapter, outcome };
};

const runStatusCheck = async (stkQuery: () => Promise<unknown>) => {
	const { context, events } = makeContext();
	const adapter = makeAdapter();
	const round = await adapter.openStkRound("pi_1");
	await adapter.updatePaymentAttemptStatusIfCurrent(round, ["STARTED"], {
		status: "PENDING",
		provider_reference: CHECKOUT_REQUEST_ID,
		sent_at: new Date(),
	});
	const add = vi.fn(async () => ({}));
	await handlePaymentStatusCheck(
		{
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			provider_account_id: "600000",
			provider_transaction_id: CHECKOUT_REQUEST_ID,
			initiation_attempt: round,
			attempt: 1,
			max_attempts: 3,
		} as never,
		context as never,
		asInternalAdapter(adapter),
		{ payment: { add } } as never,
		createProviderCircuitBreakers(),
		testDarajaAdapterFor({ stkQuery } as never),
	);
	return events;
};

const queryResult = (resultCode: string) => async () => ({
	ResponseCode: "0",
	ResponseDescription: "The service request has been accepted successfully",
	MerchantRequestID: "mr_1",
	CheckoutRequestID: CHECKOUT_REQUEST_ID,
	ResultCode: resultCode,
	ResultDesc: `Result ${resultCode}`,
});

type ProgressData = {
	resource: { id: string; last_error?: { code?: string } };
	details: Record<string, unknown>;
};

const progress = (events: SenlyRuntimeEvent[]) =>
	events.map((event) => ({
		type: event.type,
		details: (event.data as ProgressData).details,
	}));

describe("payment progress events", () => {
	test("an accepted prompt emits prompt_requested with a masked phone, then prompt_accepted", async () => {
		const { events, adapter } = await runInitiation(async () => ({
			MerchantRequestID: "mr_1",
			CheckoutRequestID: CHECKOUT_REQUEST_ID,
			ResponseCode: "0",
			ResponseDescription: "Success. Request accepted for processing",
			CustomerMessage: "Success. Request accepted for processing",
		}));

		expect(progress(events)).toEqual([
			{
				type: "payment_intent.prompt_requested",
				details: { phone: "07••••3813" },
			},
			{
				type: "payment_intent.prompt_accepted",
				details: { checkout_request_id: CHECKOUT_REQUEST_ID },
			},
		]);
		expect(JSON.stringify(events)).not.toContain("712343813");
		expect(
			adapter.paymentAttempts.map((attempt) => [
				attempt.provider_reference,
				attempt.sent_at instanceof Date,
			]),
		).toEqual([[CHECKOUT_REQUEST_ID, true]]);
	});

	test("a rejected prompt emits prompt_rejected with Senly's error", async () => {
		const { events, adapter, outcome } = await runInitiation(async () => {
			throw new ApiError("Invalid phone number.", "invalid_phone", 400);
		});

		expect(outcome).toBeInstanceOf(UnrecoverableError);
		expect(events.map((event) => event.type)).toEqual([
			"payment_intent.prompt_requested",
			"payment_intent.prompt_rejected",
		]);
		const rejected = events[1]?.data as ProgressData | undefined;
		expect(rejected?.resource.last_error?.code).toEqual(expect.any(String));
		expect(adapter.paymentAttempts.at(-1)?.last_error).toMatchObject({
			code: rejected?.resource.last_error?.code,
		});
	});

	test("a prompt with no answer from M-PESA emits prompt_unconfirmed", async () => {
		const { events } = await runInitiation(async () => {
			throw new TypeError("socket hang up");
		});

		expect(events.map((event) => event.type)).toEqual([
			"payment_intent.prompt_requested",
			"payment_intent.prompt_unconfirmed",
		]);
		const unconfirmed = events[1]?.data as ProgressData | undefined;
		expect(unconfirmed?.resource.last_error?.code).toEqual(expect.any(String));
	});

	test("an inconclusive status check emits verified pending, then the next check time", async () => {
		const before = Date.now();
		const events = await runStatusCheck(queryResult("4999"));

		expect(progress(events)).toEqual([
			{ type: "payment_intent.verified", details: { outcome: "pending" } },
			{
				type: "payment_intent.retry_scheduled",
				details: {
					attempt: 2,
					max_attempts: 3,
					next_attempt_at: expect.any(String),
				},
			},
		]);
		const retry = events[1]?.data as ProgressData | undefined;
		const next = Date.parse(String(retry?.details.next_attempt_at));
		expect(next - before).toBeGreaterThanOrEqual(60_000);
		expect(next - Date.now()).toBeLessThanOrEqual(60_000);
	});

	test.each([
		["0", "succeeded"],
		["1037", "failed"],
	])(
		"a status check with result %s emits verified %s",
		async (code, outcome) => {
			const events = await runStatusCheck(queryResult(code));

			expect(progress(events)).toEqual([
				{ type: "payment_intent.verified", details: { outcome } },
			]);
		},
	);

	test("a status query M-PESA does not answer emits verified unavailable and a retry", async () => {
		const events = await runStatusCheck(async () => {
			throw new TypeError("fetch failed");
		});

		expect(events.map((event) => event.type)).toEqual([
			"payment_intent.verified",
			"payment_intent.retry_scheduled",
		]);
		// SAFETY: first event is verified above to be payment_intent.verified carrying ProgressData.
		const verifiedData = events[0]?.data as ProgressData | undefined;
		expect(verifiedData?.details).toEqual({
			outcome: "unavailable",
		});
	});
});
