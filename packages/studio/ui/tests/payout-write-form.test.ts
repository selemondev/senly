import { isCurrency } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { AccountBalanceSnapshot } from "../../src/lanes/domain/contract";
import {
	emptyPayoutForm,
	payoutAccountNames,
	payoutFormDirty,
	validatePayout as validateWithTerms,
} from "../src/routes/payouts/form";
import type { PayoutFormValues } from "../src/routes/payouts/form";
const PHONE = "+254711111111";
const validatePayout = (values: PayoutFormValues) =>
	validateWithTerms(
		values,
		isCurrency(values.currency)
			? {
					provider: "test",
					currency: values.currency,
					min: 1,
					max: 2147483647,
					step: 1,
				}
			: null,
	);
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

const form = (patch: Partial<PayoutFormValues>): PayoutFormValues => ({
	...emptyPayoutForm("KES"),
	customerId: CUSTOMER,
	expectedPhoneNumber: PHONE,
	...patch,
});

describe("validatePayout", () => {
	it("requires the reviewed recipient and checks the provider amount limits", () => {
		const terms = {
			provider: "local",
			currency: "KES" as const,
			min: 200,
			max: 1000,
			step: 100,
		};
		const values = form({ amount: "2" });
		for (const patch of [
			{ amount: "1" },
			{ amount: "2.50" },
			{ amount: "11" },
			{ currency: "USD" },
			{ expectedPhoneNumber: null },
		])
			expect(validateWithTerms({ ...values, ...patch }, terms).state).toBe(
				"invalid",
			);
		expect(validateWithTerms(values, null).state).toBe("invalid");
		expect(validateWithTerms(values, terms)).toMatchObject({
			state: "ready",
			input: { expectedPhoneNumber: PHONE, currency: "KES", amount: 200 },
		});
	});
	it("keeps only accounts matching the selected payout currency", () => {
		const accounts: AccountBalanceSnapshot["accounts"] = [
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
			errors: { currency: "Choose a currency" },
		});
	});

	it.each([
		["JPY", "1,500", 1500],
		["KES", "1,500", 150_000],
		["KWD", "1,500.123", 1_500_123],
		["CLF", "0.0001", 1],
	] as const)("submits %s in its minor units", (currency, amount, minor) => {
		expect(validatePayout(form({ currency, amount }))).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				expectedPhoneNumber: PHONE,
				currency,
				amount: minor,
			},
		});
	});

	it("rejects a fraction of a yen and reports the largest dinar payout", () => {
		expect(validatePayout(form({ currency: "JPY", amount: "1.50" }))).toEqual({
			state: "invalid",
			errors: { amount: "Enter a whole amount, like 1,500" },
		});
		expect(
			validatePayout(form({ currency: "KWD", amount: "2,147,483.648" })),
		).toEqual({
			state: "invalid",
			errors: { amount: "Enter an amount up to 2,147,483.647" },
		});
	});

	it("sends fromBalance only when the switch is on", () => {
		expect(
			validatePayout(form({ amount: "1,500", fromBalance: true })),
		).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				expectedPhoneNumber: PHONE,
				currency: "KES",
				amount: 150_000,
				fromBalance: true,
			},
		});
		expect(
			validatePayout(form({ amount: "1,500", fromBalance: false })),
		).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				expectedPhoneNumber: PHONE,
				currency: "KES",
				amount: 150_000,
			},
		});
	});

	it("accepts decimals and trims the description", () => {
		expect(
			validatePayout(form({ amount: "250.50", description: "  Refund  " })),
		).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				expectedPhoneNumber: PHONE,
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
				customer: "Choose the customer to pay",
				currency: "Choose a currency",
				amount: "Enter an amount",
			},
		});
	});

	it("refuses text, nonpositive amounts and amounts above the largest payout", () => {
		expect(validatePayout(form({ amount: "lots" }))).toMatchObject({
			errors: {
				amount: "Enter an amount with at most two decimals, like 1,500.50",
			},
		});
		for (const amount of ["0", "-15"]) {
			expect(validatePayout(form({ amount }))).toMatchObject({
				errors: { amount: "Enter an amount above 0" },
			});
		}
		expect(validatePayout(form({ amount: "21,474,837" }))).toMatchObject({
			errors: { amount: "Enter an amount up to 21,474,836.47" },
		});
		expect(validatePayout(form({ amount: "21,474,836" }))).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				expectedPhoneNumber: PHONE,
				currency: "KES",
				amount: 2_147_483_600,
			},
		});
	});

	it("keeps the description between 2 and 100 characters when given", () => {
		expect(
			validatePayout(form({ amount: "100", description: "x" })),
		).toMatchObject({ errors: { description: "Use 2 to 100 characters" } });
		expect(
			validatePayout(form({ amount: "100", description: "x".repeat(101) })),
		).toMatchObject({ errors: { description: "Use 2 to 100 characters" } });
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
