import { describe, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { handlePaymentStatusCheck } from "@/core/queue/workers/worker";
import type { InternalAdapter } from "@/core/types/context";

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
	const add = vi.fn(async () => ({}));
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
			provider: "DARAJA",
			provider_account_id: "600000",
			provider_transaction_id: "ws_CO_1",
			attempt: 1,
			max_attempts: 3,
		} as never,
		{ options: {}, logger: console } as never,
		intentAdapter as unknown as InternalAdapter,
		{ payment: { add } } as never,
		createProviderCircuitBreakers(),
		() =>
			({
				stkQuery: async () => ({
					ResponseCode: "0",
					ResponseDescription:
						"The service request has been accepted successfully",
					MerchantRequestID: "mr_1",
					CheckoutRequestID: "ws_CO_1",
					ResultCode: resultCode,
					ResultDesc: `Result ${resultCode}`,
				}),
			}) as never,
	);

	return add.mock.calls.map(
		([name, job]) =>
			[name, job] as unknown as [
				string,
				{ type: string; data: Record<string, unknown> },
			],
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
