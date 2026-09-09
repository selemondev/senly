import { describe, expect, it } from "vitest";

import { SENLY_BASE_ERROR_CODES } from "../src/base-error-codes.js";
import { defineErrorCodes } from "../src/types/error-codes.js";

describe("defineErrorCodes", () => {
	it("creates code objects with stable string representations", () => {
		const codes = defineErrorCodes({
			CUSTOMER_NOT_FOUND: "Customer not found",
			PAYMENT_FAILED: "Payment failed",
		});

		expect(codes.CUSTOMER_NOT_FOUND).toEqual({
			code: "CUSTOMER_NOT_FOUND",
			message: "Customer not found",
			toString: expect.any(Function),
		});
		expect(String(codes.CUSTOMER_NOT_FOUND)).toBe("CUSTOMER_NOT_FOUND");
		expect(codes.PAYMENT_FAILED).not.toBe(codes.CUSTOMER_NOT_FOUND);
	});
});

describe("base error codes", () => {
	it("exposes stable codes and messages for common API failures", () => {
		expect(SENLY_BASE_ERROR_CODES.CUSTOMER_NOT_FOUND).toMatchObject({
			code: "CUSTOMER_NOT_FOUND",
			message: "Customer not found",
		});
		expect(SENLY_BASE_ERROR_CODES.URL_NOT_HTTPS).toMatchObject({
			code: "URL_NOT_HTTPS",
			message: "Webhook endpoint URL must use HTTPS",
		});
		expect(SENLY_BASE_ERROR_CODES.RATE_LIMIT_EXCEEDED.toString()).toBe(
			"RATE_LIMIT_EXCEEDED",
		);
	});
});
