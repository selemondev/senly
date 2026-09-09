import { TransactionStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	mapReversalResultCode,
	mapStkQueryResult,
} from "@/core/payments/providers/daraja-provider";
import type { STKQueryResponse } from "@/core/providers/daraja/types";

const response = (overrides: Partial<STKQueryResponse>): STKQueryResponse => ({
	ResponseCode: "0",
	ResponseDescription: "ok",
	MerchantRequestID: "m1",
	CheckoutRequestID: "ws_CO_1",
	ResultCode: "0",
	ResultDesc: "ok",
	...overrides,
});

describe("mapStkQueryResult", () => {
	test("ResultCode 0 → COMPLETED", () => {
		expect(mapStkQueryResult(response({ ResultCode: "0" }))).toBe(
			TransactionStatus.COMPLETED,
		);
	});

	test("definitive failure codes → FAILED", () => {
		for (const code of ["1", "1019", "1032", "2001", "1037"]) {
			expect(mapStkQueryResult(response({ ResultCode: code }))).toBe(
				TransactionStatus.FAILED,
			);
		}
	});

	test("query call that did not succeed → null (indeterminate)", () => {
		expect(
			mapStkQueryResult(response({ ResponseCode: "1", ResultCode: "0" })),
		).toBe(null);
	});

	test("unknown/processing result code → null (leave for retry)", () => {
		expect(mapStkQueryResult(response({ ResultCode: "500.001.1001" }))).toBe(
			null,
		);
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
