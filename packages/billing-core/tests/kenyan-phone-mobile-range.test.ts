import { describe, expect, test } from "vitest";

import { validateCheckoutFields } from "../src/checkout";

const messages = {
	emailRequiredMessage: "email required",
	emailInvalidMessage: "email invalid",
	firstNameRequiredMessage: "first name required",
	lastNameRequiredMessage: "last name required",
	requiredMessage: "phone required",
	invalidMessage: "phone invalid",
	kenyanPhoneMessage: "not an M-PESA number",
};

describe("checkout phone field", () => {
	test("the M-PESA phone field flags a Nairobi landline as not an M-PESA number", () => {
		const errors = validateCheckoutFields(
			{
				email: "wanjiru@example.com",
				firstName: "Wanjiru",
				lastName: "Kamau",
				phoneNumber: "020 2345678",
			},
			messages,
			"mobile-money",
			"mpesa",
		);

		expect(errors.phone).toBe("not an M-PESA number");
	});
});
