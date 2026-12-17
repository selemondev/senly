import { describe, expect, it } from "vitest";

import {
	CHECKOUT_DEFAULTS,
	checkoutApproveText,
	checkoutDiscountRowIndex,
	checkoutPayment,
	checkoutPayPhase,
	checkoutOrderView,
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

	it("names no merchant when none is given", () => {
		expect(checkoutTermsText("subscription", undefined)).toContain(
			"you authorize the merchant to charge you",
		);
	});
});

describe("checkoutOrderView", () => {
	const totals = {
		currency: "KES",
		subtotal: 250_000,
		discount: 0,
		tax: 0,
		total: 250_000,
		lineItems: [
			{
				priceId: "price_pro",
				description: "Acme Pro",
				quantity: 1,
				unitAmount: 250_000,
				amount: 250_000,
			},
		],
	};

	it("uses the host's props without a client", () => {
		expect(checkoutOrderView(false, undefined, totals)).toEqual({
			status: "props",
		});
	});

	it("loads until the server sends totals", () => {
		expect(checkoutOrderView(true, undefined, null)).toEqual({
			status: "loading",
		});
		expect(checkoutOrderView(true, "loading", null)).toEqual({
			status: "loading",
		});
	});

	it("fails when the options load ends without totals", () => {
		expect(checkoutOrderView(true, "error", null)).toEqual({
			status: "failed",
		});
		expect(checkoutOrderView(true, "ready", null)).toEqual({
			status: "failed",
		});
	});

	it("shows the server's amounts, titled by its one line item", () => {
		const view = checkoutOrderView(true, "ready", totals);
		expect(view.status === "server" && view.display).toMatchObject({
			price: 2500,
			total: 2500,
			title: "Acme Pro",
			items: [{ name: "Acme Pro", quantity: 1, amount: 2500 }],
		});
	});

	it("titles several line items as the order summary", () => {
		const second = { ...totals.lineItems[0]!, priceId: "price_seat" };
		const view = checkoutOrderView(true, "ready", {
			...totals,
			lineItems: [...totals.lineItems, second],
		});
		expect(view.status === "server" && view.display.title).toBe(
			CHECKOUT_DEFAULTS.orderTitle,
		);
	});

	it("adds host images by price id without touching amounts", () => {
		const view = checkoutOrderView(true, "ready", totals, {
			price_pro: "pro.png",
			price_other: "other.png",
		});
		expect(view.status === "server" && view.display.items).toEqual([
			{ name: "Acme Pro", quantity: 1, amount: 2500, image: "pro.png" },
		]);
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
