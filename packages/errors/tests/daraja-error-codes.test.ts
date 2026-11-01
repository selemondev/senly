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
		expect(error.error.url).toBe("https://senly.app/docs/errors/invalid-pin");
	});

	it("maps the Daraja invalid phone code 400.002.02 to invalid_phone_number", () => {
		const error = createProviderError(PaymentProviders.DARAJA, "400.002.02");
		expect(error.error.code).toBe("invalid_phone_number");
		expect(error.error.statusCode).toBe(400);
	});
});
