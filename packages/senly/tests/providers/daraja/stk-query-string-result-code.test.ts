import { MPESA_ERROR_SOURCE, providerPaymentError } from "@senly/errors";
import { describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { InternalAdapter } from "@/core/types/context";
import { testDarajaAdapterFor } from "@/test-support/daraja";
import {
	fakeTransactionAdapter,
	withInitiationClaim,
} from "@/test-support/initiation-claim";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("STK status check with a non-numeric final ResultCode", () => {
	test("a query ResultCode SFC_IC0003 fails the payment with provider_code SFC_IC0003", async () => {
		const add = vi.fn(
			async (
				_name: string,
				_job: { data: { result_code: number | string } },
			) => ({}),
		);
		const intentAdapter = withInitiationClaim({
			findPaymentIntentById: async () => ({
				id: "pi_1",
				amount: 100,
				currency: "KES",
				status: "PROCESSING",
				phone_number: "254712345678",
				last_error: null,
				provider_metadata: {},
				provider_transaction_id: "ws_CO_1",
				test_clock_id: null,
			}),
			updatePaymentIntent: vi.fn(async () => ({})),
		});
		const round = await intentAdapter.openStkRound("pi_1");
		await intentAdapter.updatePaymentAttemptStatusIfCurrent(
			round,
			["STARTED"],
			{ status: "PENDING", provider_reference: "ws_CO_1", sent_at: AT },
		);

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
			{
				runtimeEvents: createRuntimeEvents(),
				options: {},
				logger: console,
				adapter: fakeTransactionAdapter,
			} as never,
			intentAdapter as unknown as InternalAdapter,
			{ payment: { add } } as never,
			createProviderCircuitBreakers(),
			testDarajaAdapterFor({
				stkQuery: async () => ({
					ResponseCode: "0",
					ResponseDescription: "Accepted",
					MerchantRequestID: "mr_1",
					CheckoutRequestID: "ws_CO_1",
					ResultCode: "SFC_IC0003",
					ResultDesc: "The operator does not exist.",
				}),
			}),
		);

		const callback = add.mock.calls.find(([, job]) => job !== undefined)?.[1];
		expect(callback).toBeDefined();
		expect(
			providerPaymentError(
				"collect",
				callback!.data.result_code,
				AT,
				MPESA_ERROR_SOURCE,
			).error.provider_code,
		).toBe("SFC_IC0003");
	});

	test("a success callback that Daraja's query answers with ResultCode SFC_IC0003 queues the failure with that code", async () => {
		const add = vi.fn(
			async (
				_name: string,
				_job: { data: { result_code: number | string } },
			) => ({}),
		);
		const intentAdapter = withInitiationClaim({
			findPaymentIntentById: async () => ({
				id: "pi_1",
				amount: 100,
				currency: "KES",
				status: "PROCESSING",
				phone_number: "254712345678",
				test_clock_id: null,
			}),
			updatePaymentIntent: vi.fn(async () => ({})),
		});
		const round = await intentAdapter.openStkRound("pi_1");
		await intentAdapter.updatePaymentAttemptStatusIfCurrent(
			round,
			["STARTED"],
			{ status: "PENDING", provider_reference: "ws_CO_1", sent_at: AT },
		);

		await handlePaymentCallbackDurable(
			{
				provider: "DARAJA",
				provider_account_id: "600000",
				payment_intent_id: "pi_1",
				provider_transaction_id: "ws_CO_1",
				provider_event_id: "evt_1",
				provider_event_payload_hash: "hash_1",
				amount: 100,
				phone_mismatch: false,
				result_code: 0,
				result_description: "ok",
				verify_with_provider: true,
			},
			{
				runtimeEvents: createRuntimeEvents(),
				options: {},
				logger: console,
			} as never,
			intentAdapter as unknown as InternalAdapter,
			{} as never,
			"2026-11-26",
			{
				queues: { payment: { add } } as never,
				breakers: createProviderCircuitBreakers(),
				darajaAdapterFor: testDarajaAdapterFor({
					stkQuery: async () => ({
						ResponseCode: "0",
						ResponseDescription: "Accepted",
						MerchantRequestID: "mr_1",
						CheckoutRequestID: "ws_CO_1",
						ResultCode: "SFC_IC0003",
						ResultDesc: "The operator does not exist.",
					}),
				}),
			},
		);

		const callback = add.mock.calls.find(([, job]) => job !== undefined)?.[1];
		expect(callback?.data.result_code).toBe("SFC_IC0003");
	});
});
