import {
	normalizePhoneNumber,
	tryNormalizePhoneNumber,
} from "@senly/provider/daraja/protocol";
import { describe, expect, test } from "vitest";

import { requirePaymentPhoneNumber } from "@/core/api/routes/pay/link-payment";
import {
	customerCreateSchema,
	paymentIntentCreateRequestSchema,
	paymentMethodCreateRequestSchema,
} from "@/core/schemas/versions/2026-11-26/api";

const thrown = (run: () => void) => {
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

	test("normalizePhoneNumber refuses a Kenyan landline number with M-PESA's next steps", () => {
		expect(thrown(() => normalizePhoneNumber("254202345678"))).toMatchObject({
			errorCode: "invalid_phone_number",
			guidance: {
				action:
					"Show the customer message and collect a Safaricom number in the format 2547XXXXXXXX or 2541XXXXXXXX.",
				agent: { retry: "new_attempt", needs_customer: true },
			},
		});
	});

	test("a phone number refused before any Daraja call does not say M-PESA rejected it", () => {
		expect(thrown(() => normalizePhoneNumber("+255712345678"))).toMatchObject({
			errorCode: "invalid_phone_number",
			message: expect.not.stringMatching(/M-PESA rejected/),
		});
	});

	test.each([
		["a Nairobi landline with +254", "+254202345678"],
		["a +2540 prefix", "+254012345678"],
		["all zeros", "254000000000"],
		["the 15X range", "0150123456"],
	])("normalizePhoneNumber refuses %s", (_name, phone) => {
		expect(thrown(() => normalizePhoneNumber(phone))).toMatchObject({
			errorCode: "invalid_phone_number",
		});
		expect(tryNormalizePhoneNumber(phone)).toBeNull();
	});

	test.each([
		["0110123456", "254110123456"],
		["0140123456", "254140123456"],
		["0712-345-678", "254712345678"],
		["(0712) 345678", "254712345678"],
		["+254-712-345678", "254712345678"],
		["712 345 678", "254712345678"],
	])("normalizePhoneNumber turns %s into %s", (phone, expected) => {
		expect(normalizePhoneNumber(phone)).toBe(expected);
	});

	test("a number refused locally carries no Daraja provider code", () => {
		const error = thrown(() => normalizePhoneNumber("0712abc345678"));

		expect(error).toMatchObject({
			errorCode: "invalid_phone_number",
			statusCode: 400,
			context: expect.not.objectContaining({
				provider_code: expect.anything(),
			}),
		});
	});

	test("the November payment method and payment intent APIs refuse a Kenyan landline as phone_number while customers take any E.164 number", () => {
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
				currency: "KES",
				customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
				phone_number: landline,
			}).success,
		}).toEqual({ customer: true, paymentMethod: false, paymentIntent: false });
	});

	test("pay links, checkout and the customer portal refuse a Kenyan landline with INVALID_PHONE_NUMBER", () => {
		expect(
			thrown(() => requirePaymentPhoneNumber({ phone_number: "020 2345678" })),
		).toMatchObject({ errorCode: "INVALID_PHONE_NUMBER" });
	});
});
