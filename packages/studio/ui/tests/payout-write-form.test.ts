import { describe, expect, it } from "vitest";

import {
	AMOUNT_FORMAT,
	AMOUNT_NOT_WHOLE,
	AMOUNT_REQUIRED,
	AMOUNT_TOO_LARGE,
	AMOUNT_ZERO,
	CUSTOMER_REQUIRED,
	DESCRIPTION_LENGTH,
	emptyPayoutForm,
	payoutFormDirty,
	validatePayout,
	withoutEditedErrors,
} from "../src/routes/payouts/form";
import type { PayoutFormValues } from "../src/routes/payouts/form";

const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

const form = (patch: Partial<PayoutFormValues>): PayoutFormValues => ({
	...emptyPayoutForm(),
	customerId: CUSTOMER,
	...patch,
});

describe("validatePayout", () => {
	it("turns whole shillings into minor units", () => {
		expect(validatePayout(form({ amount: "1,500" }))).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, amount: 150_000 },
		});
	});

	it("sends fromBalance only when the switch is on", () => {
		expect(
			validatePayout(form({ amount: "1,500", fromBalance: true })),
		).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, amount: 150_000, fromBalance: true },
		});
		expect(
			validatePayout(form({ amount: "1,500", fromBalance: false })),
		).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, amount: 150_000 },
		});
	});

	it("accepts a trailing .00 and trims the description", () => {
		expect(
			validatePayout(form({ amount: "250.00", description: "  Refund  " })),
		).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, amount: 25_000, description: "Refund" },
		});
	});

	it("asks for the customer and the amount when both are missing", () => {
		expect(validatePayout(emptyPayoutForm())).toEqual({
			state: "invalid",
			errors: { customer: CUSTOMER_REQUIRED, amount: AMOUNT_REQUIRED },
		});
	});

	it("refuses shillings with cents because M-PESA pays whole shillings", () => {
		expect(validatePayout(form({ amount: "1,500.50" }))).toEqual({
			state: "invalid",
			errors: { amount: AMOUNT_NOT_WHOLE },
		});
	});

	it("refuses text, zero and amounts above the largest payout", () => {
		expect(validatePayout(form({ amount: "lots" }))).toMatchObject({
			errors: { amount: AMOUNT_FORMAT },
		});
		expect(validatePayout(form({ amount: "0" }))).toMatchObject({
			errors: { amount: AMOUNT_ZERO },
		});
		expect(validatePayout(form({ amount: "21,474,837" }))).toMatchObject({
			errors: { amount: AMOUNT_TOO_LARGE },
		});
		expect(validatePayout(form({ amount: "21,474,836" }))).toEqual({
			state: "ready",
			input: { customerId: CUSTOMER, amount: 2_147_483_600 },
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
	it("is clean until a customer, an amount or a description is set", () => {
		expect(payoutFormDirty(emptyPayoutForm())).toBe(false);
		expect(payoutFormDirty(form({ customerId: null, amount: " " }))).toBe(
			false,
		);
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

describe("withoutEditedErrors", () => {
	const errors = { customer: CUSTOMER_REQUIRED, amount: AMOUNT_REQUIRED };

	it("drops the error of the field being edited and keeps the others", () => {
		expect(withoutEditedErrors(errors, { amount: "1" })).toEqual({
			customer: CUSTOMER_REQUIRED,
		});
		expect(withoutEditedErrors(errors, { customerId: CUSTOMER })).toEqual({
			amount: AMOUNT_REQUIRED,
		});
	});

	it("keeps every error when the edit touches no field with one", () => {
		expect(withoutEditedErrors(errors, { description: "Refund" })).toEqual(
			errors,
		);
	});
});
