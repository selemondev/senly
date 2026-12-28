import {
	customerPaymentMessage,
	paymentErrorDefinitionFor,
	paymentErrorFor,
} from "@senly/errors";
import { describe, expect, it } from "vitest";

import { MPESA_ERROR_SOURCE } from "../../src/daraja/index.js";
import SERVED from "./fixtures/mpesa-served-errors.json";

const AT = new Date("2030-01-01T00:00:00.000Z");
const ENVELOPE_TYPE = {
	INVALID_REQUEST_ERROR: "invalid_request_error",
	PAYMENT_ERROR: "payment_error",
	AUTHENTICATION_ERROR: "authentication_error",
	RATE_LIMIT_ERROR: "rate_limit_error",
	PROVIDER_ERROR: "provider_error",
	API_ERROR: "api_error",
} as const;

describe("M-PESA payment errors", () => {
	it.each(Object.entries(SERVED))(
		"serves %s with the same code, type, status and text as before",
		(code, served) => {
			expect(paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE)).toEqual(
				served,
			);
			const { type, ...error } = paymentErrorFor(
				code,
				AT,
				MPESA_ERROR_SOURCE,
				"7",
			);
			expect(Object.entries(ENVELOPE_TYPE)).toContainEqual([served.type, type]);
			expect(error).toEqual({
				code: served.code,
				message: served.message,
				action: served.action,
				agent: served.agent,
				url: served.url,
				provider_code: "7",
				timestamp: "2030-01-01T00:00:00.000Z",
			});
			expect(customerPaymentMessage(code, MPESA_ERROR_SOURCE)).toBe(
				served.customerMessage,
			);
		},
	);
});
