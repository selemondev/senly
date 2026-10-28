import { TransactionStatus } from "@senly/shared";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
	createDarajaProvider,
	mapReversalResultCode,
	mapStkQueryResult,
} from "@/core/payments/providers/daraja-provider";
import { sweepIntent } from "@/core/payments/status-sweeper";
import { createDarajaClient } from "@/core/providers/daraja/client";
import type {
	DarajaClient,
	STKQueryResponse,
} from "@/core/providers/daraja/types";
import type { $fetch } from "@/core/utils/fetch";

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
		const client = {
			stkQuery: async () => response({ ResultCode: "17" }),
		} as unknown as DarajaClient;
		const onFailed = vi.fn(async () => {});
		const onConfirmed = vi.fn(async () => {});

		const outcome = await sweepIntent(
			{ id: "pi_1", provider_transaction_id: "ws_CO_1" },
			{ provider: createDarajaProvider(client), onConfirmed, onFailed },
		);

		expect(outcome).toEqual({ polled: true, action: "mark_failed" });
		expect(onFailed).toHaveBeenCalledTimes(1);
		expect(onConfirmed).not.toHaveBeenCalled();
	});
});

describe("Daraja provider queryStatus", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// Daraja answers 500.001.1001 for pending, missing and already-settled CheckoutRequestIDs alike.
	test("an HTTP 500.001.1001 query answer rejects instead of settling the intent", async () => {
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "passkey");
		const fetch = vi.fn().mockResolvedValue({
			data: null,
			error: {
				status: 500,
				requestId: "ws_CO_281020261854402708374149",
				errorCode: "500.001.1001",
				errorMessage: "The transaction does not Exist",
			},
		}) as unknown as typeof $fetch;
		const provider = createDarajaProvider(createDarajaClient({ fetch }));

		await expect(
			provider.queryStatus!({
				providerTransactionId: "ws_CO_281020261854402708374149",
			}),
		).rejects.toThrow("The transaction does not Exist");
	});
});

describe("mapReversalResultCode", () => {
	test("ResultCode 0 → SUCCEEDED", () => {
		expect(mapReversalResultCode(0)).toBe("SUCCEEDED");
	});

	test("any nonzero ResultCode → FAILED", () => {
		for (const code of [1, 21, 2001, -1]) {
			expect(mapReversalResultCode(code)).toBe("FAILED");
		}
	});
});
