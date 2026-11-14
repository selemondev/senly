import { describe, expect, it } from "vitest";

import {
	CHECKOUT_DEFAULTS,
	checkoutApproveText,
	checkoutDiscountRowIndex,
	checkoutPayment,
	checkoutPayPhase,
	checkoutTermsText,
	defaultCheckoutPaymentMethods,
	hasCheckoutFieldErrors,
	NO_CHECKOUT_FIELD_ERRORS,
	selectCheckoutOption,
	validateCheckoutFields,
} from "../src/checkout";

const messages = {
	emailRequiredMessage: "email required",
	emailInvalidMessage: "email invalid",
	firstNameRequiredMessage: "first required",
	lastNameRequiredMessage: "last required",
	requiredMessage: "phone required",
	invalidMessage: "phone invalid",
	kenyanPhoneMessage: "kenyan phone invalid",
};

const validValues = {
	email: " ada@example.com ",
	firstName: " Ada ",
	lastName: " Lovelace ",
	phoneNumber: " 0712 345 678 ",
};

describe("validateCheckoutFields", () => {
	it("returns no errors for valid values with surrounding whitespace", () => {
		expect(
			validateCheckoutFields(validValues, messages, "mobile-money", null),
		).toEqual(NO_CHECKOUT_FIELD_ERRORS);
	});

	it("reports required messages for blank fields", () => {
		expect(
			validateCheckoutFields(
				{ email: "  ", firstName: " ", lastName: "", phoneNumber: "   " },
				messages,
				"mobile-money",
				null,
			),
		).toEqual({
			email: "email required",
			firstName: "first required",
			lastName: "last required",
			phone: "phone required",
		});
	});

	it("reports invalid messages for malformed email and phone", () => {
		const errors = validateCheckoutFields(
			{ ...validValues, email: "ada@example", phoneNumber: "07-12" },
			messages,
			"mobile-money",
			null,
		);
		expect(errors.email).toBe("email invalid");
		expect(errors.phone).toBe("phone invalid");
		expect(errors.firstName).toBeNull();
	});

	it("rejects a phone made only of spaces and plus signs", () => {
		expect(
			validateCheckoutFields(
				{ ...validValues, phoneNumber: "+ +" },
				messages,
				"mobile-money",
				null,
			).phone,
		).toBe("phone invalid");
	});

	it("holds M-Pesa numbers to the Kenyan rule the payment API applies", () => {
		for (const phoneNumber of ["0712", "+15551234567"]) {
			expect(
				validateCheckoutFields(
					{ ...validValues, phoneNumber },
					messages,
					"mobile-money",
					"mpesa",
				).phone,
			).toBe("kenyan phone invalid");
		}
		expect(
			validateCheckoutFields(validValues, messages, "mobile-money", "mpesa"),
		).toEqual(NO_CHECKOUT_FIELD_ERRORS);
	});

	it("holds Airtel Money numbers to the Kenyan rule with the invalid message", () => {
		expect(
			validateCheckoutFields(
				{ ...validValues, phoneNumber: "+15551234567" },
				messages,
				"mobile-money",
				"airtel-money",
			).phone,
		).toBe("phone invalid");
		expect(
			validateCheckoutFields(
				validValues,
				messages,
				"mobile-money",
				"airtel-money",
			).phone,
		).toBeNull();
	});

	it("keeps the general phone rule for other networks", () => {
		expect(
			validateCheckoutFields(
				{ ...validValues, phoneNumber: "+15551234567" },
				messages,
				"mobile-money",
				"t-kash",
			).phone,
		).toBeNull();
	});
});

describe("hasCheckoutFieldErrors", () => {
	it("is false when every field is clear", () => {
		expect(hasCheckoutFieldErrors(NO_CHECKOUT_FIELD_ERRORS)).toBe(false);
	});

	it("is true when any single field has a message", () => {
		for (const key of ["email", "firstName", "lastName", "phone"] as const) {
			expect(
				hasCheckoutFieldErrors({ ...NO_CHECKOUT_FIELD_ERRORS, [key]: "x" }),
			).toBe(true);
		}
	});

	it("treats an empty message as no error", () => {
		expect(
			hasCheckoutFieldErrors({ ...NO_CHECKOUT_FIELD_ERRORS, email: "" }),
		).toBe(false);
	});
});

describe("checkoutPayment", () => {
	it("trims the contact fields and keeps the selection as given", () => {
		expect(
			checkoutPayment(validValues, {
				business: true,
				paymentMethod: "mobile-money",
				network: null,
			}),
		).toEqual({
			email: "ada@example.com",
			firstName: "Ada",
			lastName: "Lovelace",
			phoneNumber: "0712 345 678",
			business: true,
			paymentMethod: "mobile-money",
			network: null,
		});
	});

	it("hands over an M-Pesa number as +254 followed by 9 digits", () => {
		expect(
			checkoutPayment(validValues, {
				business: false,
				paymentMethod: "mobile-money",
				network: "mpesa",
			}).phoneNumber,
		).toBe("+254712345678");
	});
});

describe("checkoutPayPhase", () => {
	it("maps each status to the pay button phase", () => {
		expect(checkoutPayPhase("idle")).toBe("idle");
		expect(checkoutPayPhase("processing")).toBe("pending");
		expect(checkoutPayPhase("succeeded")).toBe("paid");
		expect(checkoutPayPhase("failed")).toBe("idle");
	});
});

describe("checkoutApproveText", () => {
	it("names the masked phone when one is entered", () => {
		expect(checkoutApproveText("0712 345 678")).toBe(
			"Approve the payment on your phone (0712 ···678)",
		);
	});

	it("shows a short number unmasked", () => {
		expect(checkoutApproveText("0712 34")).toBe(
			"Approve the payment on your phone (071234)",
		);
	});

	it("omits the phone when it is blank", () => {
		expect(checkoutApproveText("   ")).toBe(
			"Approve the payment on your phone",
		);
	});
});

describe("checkoutTermsText", () => {
	it("names the merchant for subscriptions", () => {
		expect(checkoutTermsText("subscription", "Acme")).toBe(
			"By subscribing, you authorize Acme to charge you according to their terms until you cancel.",
		);
	});

	it("has no default terms for one-off payments", () => {
		expect(checkoutTermsText("payment", "Acme")).toBeNull();
	});
});

describe("checkoutDiscountRowIndex", () => {
	it("places the discount after every row when none is emphasised", () => {
		expect(
			checkoutDiscountRowIndex([
				{ label: "Subtotal", value: 10 },
				{ label: "Tax", value: 1 },
			]),
		).toBe(2);
	});

	it("places the discount before the first emphasised row", () => {
		expect(
			checkoutDiscountRowIndex([
				{ label: "Subtotal", value: 10 },
				{ label: "Total", value: 11, emphasis: true },
				{ label: "Due today", value: 11, emphasis: true },
			]),
		).toBe(1);
	});

	it("is zero for an empty summary", () => {
		expect(checkoutDiscountRowIndex([])).toBe(0);
	});
});

describe("selectCheckoutOption", () => {
	const options = [{ id: "a" }, { id: "b" }];

	it("finds the option by id", () => {
		expect(selectCheckoutOption(options, "b")).toBe(options[1]);
	});

	it("falls back to the first option for an unknown id", () => {
		expect(selectCheckoutOption(options, "")).toBe(options[0]);
	});

	it("is undefined when there are no options", () => {
		expect(selectCheckoutOption([], "a")).toBeUndefined();
	});
});

describe("defaultCheckoutPaymentMethods", () => {
	it("offers mobile money with the given networks", () => {
		const networks = [{ id: "mpesa", label: "M-Pesa" }];
		expect(defaultCheckoutPaymentMethods(networks)).toEqual([
			{
				id: "mobile-money",
				kind: "mobile-money",
				label: CHECKOUT_DEFAULTS.mobileMoneyLabel,
				networks,
			},
		]);
	});
});
