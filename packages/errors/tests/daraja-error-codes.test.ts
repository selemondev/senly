import { PaymentProviders } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { createProviderError } from "../src/index.js";

describe("Daraja result code mapping", () => {
	it("maps STK ResultCode 2001 to invalid_pin", () => {
		const error = createProviderError(PaymentProviders.DARAJA, "2001");
		expect(error.error.code).toBe("invalid_pin");
		expect(error.error.statusCode).toBe(402);
		expect(error.error.type).toBe("PAYMENT_ERROR");
		expect(error.error.action).toBe(
			"Show the customer message and offer a new payment.",
		);
		expect(error.error.url).toBe("https://senly.dev/docs/errors/invalid-pin");
	});

	it("maps the Daraja invalid phone code 400.002.02 to invalid_phone_number", () => {
		const error = createProviderError(PaymentProviders.DARAJA, "400.002.02");
		expect(error.error.code).toBe("invalid_phone_number");
		expect(error.error.statusCode).toBe(400);
	});

	it("maps the STK Push and Reversal invalid token code 404.001.03 to invalid_access_token", () => {
		const error = createProviderError(PaymentProviders.DARAJA, "404.001.03");
		expect(error.error.code).toBe("invalid_access_token");
		expect(error.error.statusCode).toBe(401);
		expect(error.error.provider_code).toBe("404.001.03");
	});

	it("maps 500.001.1001 to transaction_in_progress with a 60 second wait", () => {
		const error = createProviderError(
			PaymentProviders.DARAJA,
			" 500.001.1001 ",
		);
		expect(error.error.code).toBe("transaction_in_progress");
		expect(error.error.statusCode).toBe(409);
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
				createProviderError(PaymentProviders.DARAJA, code).error.code,
			).toBe("unknown_error");
		},
	);
});
