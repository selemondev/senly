import { providerPaymentError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { MPESA_ERROR_SOURCE } from "../../src/daraja/index.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("Daraja result code mapping", () => {
	it("maps STK ResultCode 2001 to invalid_pin", () => {
		const error = providerPaymentError(
			"collect",
			"2001",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("invalid_pin");
		expect(error.definition.statusCode).toBe(402);
		expect(error.definition.type).toBe("PAYMENT_ERROR");
		expect(error.error.action).toBe(
			"Show the customer message and offer a new attempt.",
		);
		expect(error.error.url).toBe("https://senly.dev/docs/errors/invalid-pin");
	});

	it("maps the Daraja invalid phone code 400.002.02 to invalid_phone_number", () => {
		const error = providerPaymentError(
			"collect",
			"400.002.02",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("invalid_phone_number");
		expect(error.definition.statusCode).toBe(400);
	});

	it("maps the STK Push and Reversal invalid token code 404.001.03 to invalid_access_token", () => {
		const error = providerPaymentError(
			"collect",
			"404.001.03",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("invalid_access_token");
		expect(error.definition.statusCode).toBe(401);
		expect(error.error.provider_code).toBe("404.001.03");
	});

	it("maps 500.001.1001 to transaction_in_progress with a 60 second wait", () => {
		const error = providerPaymentError(
			"collect",
			" 500.001.1001 ",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("transaction_in_progress");
		expect(error.definition.statusCode).toBe(409);
		expect(error.error.agent).toMatchObject({
			retry: "after_wait",
			wait_seconds: 60,
		});
		expect(error.error.provider_code).toBe("500.001.1001");
	});

	it.each(["404.001.031", "500.001.100", "500.001"])(
		"leaves the near-miss code %s as unknown_error",
		(code) => {
			expect(
				providerPaymentError("collect", code, AT, MPESA_ERROR_SOURCE).error
					.code,
			).toBe("unknown_error");
		},
	);
});
