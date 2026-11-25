import { describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { DarajaProviderError } from "@/core/providers/daraja/client";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { handlePaymentStatusCheck } from "@/core/queue/workers/worker";
import { createRuntimeEvents } from "@/core/runtime/events";
import { testDarajaAdapterFor } from "@/test-support/daraja";
import {
	asInternalAdapter,
	fakeTransactionAdapter,
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const workerContext = {
	runtimeEvents: createRuntimeEvents(),
	options: {},
	logger: console,
	adapter: fakeTransactionAdapter,
	paymentRegistry: createTestPaymentRegistry(),
} as never;

const intent = {
	id: "pi_1",
	amount: 100,
	currency: "KES",
	status: "PROCESSING",
	phone_number: "254712345678",
	last_error: null,
	provider_metadata: {},
	provider_transaction_id: "ws_CO_1",
	test_clock_id: null,
};

const storedPrompt = async (
	updatePaymentIntent: (id: string, patch: IntentPatch) => Promise<void>,
) => {
	const store = withInitiationClaim({
		findPaymentIntentById: async () => structuredClone(intent),
		updatePaymentIntent: async (id: string, patch: IntentPatch) => {
			await updatePaymentIntent(id, patch);
			return { ...structuredClone(intent), ...patch };
		},
	});
	const round = await store.openStkRound("pi_1");
	await store.updatePaymentAttemptStatusIfCurrent(round, ["STARTED"], {
		status: "PENDING",
		provider_reference: "ws_CO_1",
		sent_at: new Date(),
	});
	return { store, round };
};

const FINAL_FAILURE_CODES = [
	"1",
	"2",
	"3",
	"4",
	"8",
	"17",
	"1019",
	"1025",
	"1032",
	"1037",
	"2001",
	"2028",
	"8006",
	"SFC_IC0003",
];

const runStatusCheck = async (resultCode: string) => {
	const add = vi.fn(async (_name: string, _job: unknown) => ({}));
	const { store, round } = await storedPrompt(async () => {});

	await handlePaymentStatusCheck(
		{
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			provider_account_id: "600000",
			provider_transaction_id: "ws_CO_1",
			initiation_attempt: round,
			attempt: 1,
			max_attempts: 3,
		} as never,
		workerContext,
		asInternalAdapter(store),
		{ payment: { add } } as never,
		createProviderCircuitBreakers(),
		testDarajaAdapterFor({
			stkQuery: async () => ({
				ResponseCode: "0",
				ResponseDescription:
					"The service request has been accepted successfully",
				MerchantRequestID: "mr_1",
				CheckoutRequestID: "ws_CO_1",
				ResultCode: resultCode,
				ResultDesc: `Result ${resultCode}`,
			}),
		}),
	);

	return add.mock.calls.map(
		([name, job]) =>
			[name, job] as [string, { type: string; data: Record<string, unknown> }],
	);
};

describe("STK status check", () => {
	test("ResultCode 1037 fails the intent", async () => {
		const jobs = await runStatusCheck("1037");

		expect(jobs).toHaveLength(1);
		expect(jobs[0]![1]).toMatchObject({
			type: "callback",
			data: { payment_intent_id: "pi_1", result_code: 1037 },
		});
	});

	test("every final ResultCode settles instead of re-querying", async () => {
		for (const code of FINAL_FAILURE_CODES) {
			const jobs = await runStatusCheck(code);

			expect(
				jobs.map(([, job]) => job.type),
				`ResultCode ${code}`,
			).toEqual(["callback"]);
		}
	});

	test("ResultCode 4999 re-queries instead of settling", async () => {
		const jobs = await runStatusCheck("4999");

		expect(jobs.map(([, job]) => job.type)).toEqual(["status_check"]);
	});
});

const runFinalStatusCheck = async (stkQuery: DarajaClient["stkQuery"]) => {
	const updatePaymentIntent = vi.fn(async (_id: string, _patch: unknown) => {});
	const add = vi.fn(async () => ({}));
	const { store, round } = await storedPrompt(updatePaymentIntent);

	await handlePaymentStatusCheck(
		{
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			provider_account_id: "600000",
			provider_transaction_id: "ws_CO_1",
			initiation_attempt: round,
			attempt: 3,
			max_attempts: 3,
		} as never,
		workerContext,
		// SAFETY: a final status check reads the intent and writes it under lock, both of which the fake provides.
		store as never,
		{ payment: { add } } as never,
		createProviderCircuitBreakers(),
		testDarajaAdapterFor({ stkQuery }),
	);

	expect(add).not.toHaveBeenCalled();
	expect(updatePaymentIntent).toHaveBeenCalledTimes(1);
	const patch = updatePaymentIntent.mock.calls[0]![1] as Record<
		string,
		unknown
	>;
	expect(patch).not.toHaveProperty("status");
	return patch.last_error as Record<string, unknown>;
};

describe("STK status check that runs out of attempts", () => {
	test("a Daraja HTTP 429 stores rate_limit_exceeded and keeps the intent processing", async () => {
		const lastError = await runFinalStatusCheck(async () =>
			DarajaProviderError(429, 429),
		);

		expect(lastError).toEqual({
			type: "rate_limit_error",
			code: "rate_limit_exceeded",
			message:
				"M-PESA turned the request away for too many requests in a short time.",
			action:
				"Wait 60 seconds before sending more requests; check the payment status before charging again.",
			agent: {
				retry: "after_wait",
				wait_seconds: 60,
				needs_customer: false,
				instruction:
					"Wait 60 seconds, then check GET /payment_intents/:id before sending any new payment request.",
			},
			url: "https://senly.dev/docs/errors/rate-limit-exceeded",
			provider_code: "429",
			timestamp: expect.any(String),
		});
	});

	test("a Daraja HTTP 503 stores provider_unavailable", async () => {
		const lastError = await runFinalStatusCheck(async () =>
			DarajaProviderError(503, 503),
		);

		expect(lastError).toMatchObject({
			code: "provider_unavailable",
			provider_code: "503",
		});
	});

	test("a result that stays non-final stores payment_status_unknown with the raw code", async () => {
		const lastError = await runFinalStatusCheck(async () => ({
			ResponseCode: "0",
			ResponseDescription: "The service request has been accepted successfully",
			MerchantRequestID: "mr_1",
			CheckoutRequestID: "ws_CO_1",
			ResultCode: "4999",
			ResultDesc: "The transaction is still under processing",
		}));

		expect(lastError).toMatchObject({
			type: "provider_error",
			code: "payment_status_unknown",
			provider_code: "4999",
		});
		expect(JSON.stringify(lastError)).not.toContain("under processing");
	});

	test("a refused query stores the registry error for its response code", async () => {
		const lastError = await runFinalStatusCheck(async () => ({
			ResponseCode: "500.003.02",
			ResponseDescription: "System is busy. Please try again in few minutes.",
			MerchantRequestID: "mr_1",
			CheckoutRequestID: "ws_CO_1",
			ResultCode: "",
			ResultDesc: "",
		}));

		expect(lastError).toMatchObject({
			code: "provider_unavailable",
			provider_code: "500.003.02",
		});
		expect(JSON.stringify(lastError)).not.toContain("System is busy");
	});

	test("a network failure stores payment_status_unknown", async () => {
		const lastError = await runFinalStatusCheck(async () => {
			throw new TypeError("fetch failed");
		});

		expect(lastError).toMatchObject({
			code: "payment_status_unknown",
			provider_code: null,
		});
		expect(JSON.stringify(lastError)).not.toContain("fetch failed");
	});
});
