import { providerPaymentError } from "@senly/errors";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "@senly/provider/daraja/protocol";
import { describe, expect, test } from "vitest";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("STK ResultCodes that end a payment", () => {
	test.each([...DARAJA_STK_FINAL_FAILURE_CODES])(
		"STK ResultCode %s that fails a payment stores a named payment error, not unknown_error",
		(code) => {
			expect(
				providerPaymentError("collect", code, AT, MPESA_ERROR_SOURCE).error
					.code,
			).not.toBe("unknown_error");
		},
	);
});
