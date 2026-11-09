import { describe, expect, test } from "vitest";

import { requirePaymentPhoneNumber } from "@/core/api/routes/pay/link-payment";
import { normalizePhoneNumber } from "@/core/providers/daraja/utils";
import {
	customerCreateSchema,
	paymentIntentCreateRequestSchema,
	paymentMethodCreateRequestSchema,
} from "@/core/schemas";

const thrown = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		return error;
	}
	return null;
};

describe("phone numbers sent to M-PESA", () => {
	test("normalizePhoneNumber refuses a number with letters in it instead of dropping the letters", () => {
		expect(thrown(() => normalizePhoneNumber("0712abc345678"))).toMatchObject({
			errorCode: "invalid_phone_number",
		});
	});

	test("normalizePhoneNumber refuses a Kenyan landline number", () => {
		expect(thrown(() => normalizePhoneNumber("254202345678"))).toMatchObject({
			errorCode: "invalid_phone_number",
		});
	});

	test("a phone number refused before any Daraja call does not say M-PESA rejected it", () => {
		expect(thrown(() => normalizePhoneNumber("+255712345678"))).toMatchObject({
			errorCode: "invalid_phone_number",
			message: expect.not.stringMatching(/M-PESA rejected/),
		});
	});

	test("the customer, payment method and payment intent APIs refuse a Kenyan landline as phone_number", () => {
		const landline = "+254202345678";
		expect({
			customer: customerCreateSchema.safeParse({
				first_name: "Wanjiru",
				email: "wanjiru@example.com",
				phone_number: landline,
			}).success,
			paymentMethod: paymentMethodCreateRequestSchema.safeParse({
				customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
				phone_number: landline,
			}).success,
			paymentIntent: paymentIntentCreateRequestSchema.safeParse({
				amount: 1000,
				customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
				phone_number: landline,
			}).success,
		}).toEqual({ customer: false, paymentMethod: false, paymentIntent: false });
	});

	test("pay links, checkout and the customer portal refuse a Kenyan landline with INVALID_PHONE_NUMBER", () => {
		expect(
			thrown(() => requirePaymentPhoneNumber({ phone_number: "020 2345678" })),
		).toMatchObject({ errorCode: "INVALID_PHONE_NUMBER" });
	});
});
