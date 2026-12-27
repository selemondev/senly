import { TransactionStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { sweepIntent } from "@/core/payments/status-sweeper";
import { DARAJA_NETWORK_ID, mapStkQueryResult } from "@/core/providers/daraja";
import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import type { STKQueryResponse } from "@/core/providers/daraja/types";
import {
	createTestDarajaAdapter,
	NO_CANCEL,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

const response = (overrides: Partial<STKQueryResponse>): STKQueryResponse => ({
	ResponseCode: "0",
	ResponseDescription: "ok",
	MerchantRequestID: "m1",
	CheckoutRequestID: "ws_CO_1",
	ResultCode: "0",
	ResultDesc: "ok",
	...overrides,
});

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

describe("mapStkQueryResult", () => {
	test("ResultCode 0 → COMPLETED", () => {
		expect(mapStkQueryResult(response({ ResultCode: "0" }))).toBe(
			TransactionStatus.COMPLETED,
		);
	});

	test("definitive failure codes → FAILED", () => {
		for (const code of FINAL_FAILURE_CODES) {
			expect(
				mapStkQueryResult(response({ ResultCode: code })),
				`ResultCode ${code}`,
			).toBe(TransactionStatus.FAILED);
		}
	});

	test("query call that did not succeed → null (indeterminate)", () => {
		expect(
			mapStkQueryResult(response({ ResponseCode: "1", ResultCode: "0" })),
		).toBe(null);
	});

	test("still-processing result code 4999 → null (leave for retry)", () => {
		expect(mapStkQueryResult(response({ ResultCode: "4999" }))).toBe(null);
	});
});

describe("status sweep over a Daraja query", () => {
	test("ResultCode 17 fails the intent", async () => {
		const adapter = createTestDarajaAdapter({
			stkQuery: async () => response({ ResultCode: "17" }),
		});
		const onFailed = vi.fn(async () => {});
		const onConfirmed = vi.fn(async () => {});

		const outcome = await sweepIntent(
			{ id: "pi_1", provider_transaction_id: "ws_CO_1" },
			{
				queryStatus: async (providerReference) => {
					const raw = await adapter.directClient.stkQuery(
						{ checkout_request_id: providerReference },
						NO_CANCEL,
					);
					return {
						status: mapStkQueryResult(raw),
						providerReference,
						amount: null,
						raw,
					};
				},
				onConfirmed,
				onFailed,
			},
		);

		expect(outcome).toEqual({ polled: true, action: "mark_failed" });
		expect(onFailed).toHaveBeenCalledTimes(1);
		expect(onConfirmed).not.toHaveBeenCalled();
	});
});

describe("M-PESA adapter unreceipted query", () => {
	test.each([
		[{ CheckoutRequestID: "ws_CO_other" }, "pending"],
		[{ MerchantRequestID: "another_merchant_request" }, "pending"],
		[{ ResponseCode: "1" }, "pending"],
		[{ ResultCode: "4999" }, "pending"],
		[{ ResultCode: "1032" }, "failed"],
	] as const)("a query with %j stays %s", async (overrides, expected) => {
		const adapter = createTestDarajaAdapter({
			stkQuery: async () => response(overrides),
		});
		const result = await adapter.collect?.query?.(
			{
				reference: "pa_1",
				network: DARAJA_NETWORK_ID,
				providerReference: "ws_CO_1",
				providerFacts: { merchant_request_id: "m1" },
				events: [],
				now: new Date(),
			},
			NO_CANCEL.signal,
		);
		expect(result?.status).toBe(expected);
	});

	test("an HTTP 500.001.1001 query answer rejects instead of settling the intent", async () => {
		const error = {
			status: 500,
			requestId: "ws_CO_281020261854402708374149",
			errorCode: "500.001.1001",
			errorMessage: "The transaction does not Exist",
		};
		const fetch: DarajaFetch = vi.fn(async () => ({
			data: null,
			error,
		}));
		const adapter = createTestDarajaAdapter(
			createDarajaClient({ fetch, settings: () => TEST_DARAJA_SETTINGS }),
		);

		await expect(
			adapter.directClient.stkQuery(
				{ checkout_request_id: "ws_CO_281020261854402708374149" },
				NO_CANCEL,
			),
		).rejects.toThrow("The transaction does not Exist");
	});
});
