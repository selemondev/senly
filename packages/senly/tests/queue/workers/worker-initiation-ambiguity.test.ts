import { ApiError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import {
	classifyProviderInitiationFailure,
	outcomeUnknownMessage,
	outcomeUnknownResolution,
	PROVIDER_OUTCOME_UNKNOWN_CODE,
} from "@/core/providers/daraja/initiation-outcome";
import {
	handlePaymentInitiation,
	handleRefundInitiation,
} from "@/core/queue/workers/worker";
import type { InternalAdapter } from "@/core/types/context";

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

	test("the unknown-outcome message carries the transport cause", () => {
		expect(outcomeUnknownMessage(new Error("socket hang up"))).toContain(
			"socket hang up",
		);
	});

	test("the reconciliation marker forbids automatic retry", () => {
		expect(outcomeUnknownResolution.safe_to_retry).toBe(false);
		expect(outcomeUnknownResolution.action).toBe("reconcile");
	});
});

describe("handlePaymentInitiation ambiguity", () => {
	const makeAdapter = () => {
		const updates: Array<Record<string, unknown>> = [];
		return {
			updates,
			findPaymentIntentById: async () => ({
				id: "pi_1",
				status: "PROCESSING",
				provider_metadata: {},
				provider_transaction_id: null,
			}),
			updatePaymentIntent: async (
				_id: string,
				data: Record<string, unknown>,
			) => {
				updates.push(data);
			},
		};
	};

	const jobData = {
		payment_intent_id: "pi_1",
		phone_number: "254712345678",
		amount: 100,
		provider: "DARAJA",
		provider_account_id: "600000",
	};

	const passThroughBreaker = {
		darajaFn: { fire: async (fn: () => Promise<unknown>) => fn() },
	};

	test("ambiguous transport failure records unknown and does not rethrow", async () => {
		const adapter = makeAdapter();
		const darajaClient = {
			stkPush: async () => {
				throw new TypeError("socket hang up");
			},
		};

		await handlePaymentInitiation(
			jobData as never,
			adapter as unknown as InternalAdapter,
			{} as never,
			passThroughBreaker as never,
			() => darajaClient as never,
		);

		expect(adapter.updates).toHaveLength(1);
		expect(adapter.updates[0]!.last_error).toMatchObject({
			code: PROVIDER_OUTCOME_UNKNOWN_CODE,
		});
		expect(adapter.updates[0]!.provider_metadata).toMatchObject({
			initiation_outcome: "unknown",
		});
	});

	test("definitive provider rejection still rethrows", async () => {
		const adapter = makeAdapter();
		const darajaClient = {
			stkPush: async () => {
				throw new ApiError("Insufficient funds.", "insufficient_funds", 402);
			},
		};

		await expect(
			handlePaymentInitiation(
				jobData as never,
				adapter as unknown as InternalAdapter,
				{} as never,
				passThroughBreaker as never,
				() => darajaClient as never,
			),
		).rejects.toBeInstanceOf(ApiError);
	});
});

describe("handleRefundInitiation ambiguity", () => {
	const makeAdapter = () => {
		const refundUpdates: Array<Record<string, unknown>> = [];
		return {
			refundUpdates,
			findRefundById: async () => ({
				id: "ref_1",
				status: "PROCESSING",
				provider: "DARAJA",
				payment_intent_id: "pi_1",
				amount: 100,
				description: null,
				provider_metadata: {},
			}),
			findPaymentIntentById: async () => ({
				id: "pi_1",
				amount: 100,
				provider_transaction_id: "ws_CO_1",
			}),
			sumRefundAmountByPaymentIntent: async () => 0,
			sumReversedShillingsByPaymentIntent: async () => 0,
			updateRefund: async (_id: string, data: Record<string, unknown>) => {
				refundUpdates.push(data);
			},
			updateRefundStatusIfCurrent: async () => null,
		};
	};

	test("ambiguous transport failure records unknown and does not rethrow", async () => {
		const adapter = makeAdapter();
		// The breaker itself throws (before invoking the provider) — modelling a
		// transport failure after the reversal may have been sent.
		const throwingBreaker = {
			darajaFn: {
				fire: async () => {
					throw new TypeError("socket hang up");
				},
			},
		};

		await handleRefundInitiation(
			{ refund_id: "ref_1" } as never,
			{} as never,
			adapter as unknown as InternalAdapter,
			{} as never,
			"2026-08-27" as never,
			throwingBreaker as never,
			{} as never,
		);

		expect(adapter.refundUpdates).toHaveLength(1);
		expect(adapter.refundUpdates[0]!.provider_metadata).toMatchObject({
			initiation_outcome: "unknown",
		});
		expect(adapter.refundUpdates[0]!.failure_reason).toContain(
			"outcome unknown",
		);
	});
});
