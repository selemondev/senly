import { createPaymentError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { handlePaymentStatusCheck } from "@/core/queue/workers/worker";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { InternalAdapter } from "@/core/types/context";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("STK status check with a non-numeric final ResultCode", () => {
	test("a query ResultCode SFC_IC0003 fails the payment with provider_code SFC_IC0003", async () => {
		const add = vi.fn(
			async (_name: string, _job: { data: { result_code: number } }) => ({}),
		);
		const intentAdapter = {
			findPaymentIntentById: async () => ({
				id: "pi_1",
				amount: 100,
				status: "PROCESSING",
				provider_metadata: {},
				provider_transaction_id: "ws_CO_1",
				test_clock_id: null,
			}),
			updatePaymentIntent: vi.fn(async () => {}),
		};

		await handlePaymentStatusCheck(
			{
				payment_intent_id: "pi_1",
				provider: PaymentProviders.DARAJA,
				provider_account_id: "600000",
				provider_transaction_id: "ws_CO_1",
				attempt: 1,
				max_attempts: 3,
			} as never,
			{
				runtimeEvents: createRuntimeEvents(),
				options: {},
				logger: console,
			} as never,
			intentAdapter as unknown as InternalAdapter,
			{ payment: { add } } as never,
			createProviderCircuitBreakers(),
			() =>
				({
					stkQuery: async () => ({
						ResponseCode: "0",
						ResponseDescription: "Accepted",
						MerchantRequestID: "mr_1",
						CheckoutRequestID: "ws_CO_1",
						ResultCode: "SFC_IC0003",
						ResultDesc: "The operator does not exist.",
					}),
				}) as never,
		);

		const callback = add.mock.calls.find(([, job]) => job !== undefined)?.[1];
		expect(callback).toBeDefined();
		expect(
			createPaymentError(
				PaymentProviders.DARAJA,
				callback!.data.result_code,
				AT,
			).provider_code,
		).toBe("SFC_IC0003");
	});
});
