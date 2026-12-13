import { describe, expect, it } from "vitest";

import {
	AMOUNT_FORMAT,
	AMOUNT_REQUIRED,
	AMOUNT_TOO_LARGE,
	AMOUNT_ZERO,
	CURRENCY_REQUIRED,
	CUSTOMER_REQUIRED,
	DESCRIPTION_LENGTH,
	emptyPayoutForm,
	payoutAccountNames,
	payoutFormDirty,
	validatePayout,
} from "../src/routes/payouts/form";
import type { PayoutFormValues } from "../src/routes/payouts/form";

const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

const form = (patch: Partial<PayoutFormValues>): PayoutFormValues => ({
	...emptyPayoutForm("KES"),
	customerId: CUSTOMER,
	...patch,
});

describe("validatePayout", () => {
	it("keeps only accounts matching the selected payout currency", () => {
		const accounts = [
			{ name: "Reserve", currency: "USD", available: 100 },
			{ name: "Operating", currency: "KES", available: 100 },
			{ name: "Reserve", currency: "USD", available: 200 },
		];
		expect(payoutAccountNames(accounts, "USD")).toEqual(["Reserve"]);
		expect(payoutAccountNames(accounts, "KES")).toEqual(["Operating"]);
	});

	it("rejects unpublished currencies before submitting a payout", () => {
		expect(validatePayout(form({ currency: "XYZ", amount: "15" }))).toEqual({
			state: "invalid",
			errors: { currency: CURRENCY_REQUIRED },
		});
	});

	it("turns major units into minor units with currency", () => {
		expect(validatePayout(form({ amount: "1,500" }))).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, currency: "KES", amount: 150_000 },
		});
	});

	it("sends fromBalance only when the switch is on", () => {
		expect(
			validatePayout(form({ amount: "1,500", fromBalance: true })),
		).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				currency: "KES",
				amount: 150_000,
				fromBalance: true,
			},
		});
		expect(
			validatePayout(form({ amount: "1,500", fromBalance: false })),
		).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, currency: "KES", amount: 150_000 },
		});
	});

	it("accepts decimals and trims the description", () => {
		expect(
			validatePayout(form({ amount: "250.50", description: "  Refund  " })),
		).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				currency: "KES",
				amount: 25_050,
				description: "Refund",
			},
		});
	});

	it("asks for the customer, currency and amount when missing", () => {
		expect(validatePayout(emptyPayoutForm())).toEqual({
			state: "invalid",
			errors: {
				customer: CUSTOMER_REQUIRED,
				currency: CURRENCY_REQUIRED,
				amount: AMOUNT_REQUIRED,
			},
		});
	});

	it("refuses text, nonpositive amounts and amounts above the largest payout", () => {
		expect(validatePayout(form({ amount: "lots" }))).toMatchObject({
			errors: { amount: AMOUNT_FORMAT },
		});
		for (const amount of ["0", "-15"]) {
			expect(validatePayout(form({ amount }))).toMatchObject({
				errors: { amount: AMOUNT_ZERO },
			});
		}
		expect(validatePayout(form({ amount: "21,474,837" }))).toMatchObject({
			errors: { amount: AMOUNT_TOO_LARGE },
		});
		expect(validatePayout(form({ amount: "21,474,836" }))).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, currency: "KES", amount: 2_147_483_600 },
		});
	});

	it("keeps the description between 2 and 100 characters when given", () => {
		expect(
			validatePayout(form({ amount: "100", description: "x" })),
		).toMatchObject({ errors: { description: DESCRIPTION_LENGTH } });
		expect(
			validatePayout(form({ amount: "100", description: "x".repeat(101) })),
		).toMatchObject({ errors: { description: DESCRIPTION_LENGTH } });
		expect(
			validatePayout(form({ amount: "100", description: "x".repeat(100) })),
		).toMatchObject({ state: "ready" });
	});
});

describe("payoutFormDirty", () => {
	it("distinguishes account and currency changes from the defaults", () => {
		const initial = emptyPayoutForm("KES");
		expect(payoutFormDirty(initial, "KES")).toBe(false);
		expect(payoutFormDirty(initial, "USD")).toBe(true);
		expect(payoutFormDirty({ ...initial, account: "Reserve" }, "KES")).toBe(
			true,
		);
	});

	it("is clean until a customer, an amount or a description is set", () => {
		expect(payoutFormDirty(emptyPayoutForm())).toBe(false);
		expect(
			payoutFormDirty({
				...emptyPayoutForm(),
				customerId: null,
				amount: " ",
			}),
		).toBe(false);
		expect(payoutFormDirty(form({}))).toBe(true);
		expect(payoutFormDirty(form({ customerId: null, amount: "5" }))).toBe(true);
		expect(
			payoutFormDirty(form({ customerId: null, description: "Refund" })),
		).toBe(true);
		expect(payoutFormDirty(form({ customerId: null, fromBalance: true }))).toBe(
			true,
		);
	});
});
