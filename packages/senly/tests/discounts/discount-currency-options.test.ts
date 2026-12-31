import { describe, expect, test } from "vitest";

import { priceInvoiceLines } from "@/core/db/adapters/internal/invoice-pricing";
import {
	discountAmountsIn,
	discountHoldsAmount,
	type DiscountWithAmounts,
} from "@/core/discounts/currency-options";
import {
	calculateDiscountAmount,
	stackDiscounts,
} from "@/core/discounts/stack";
import { discountCreateColumns } from "@/core/schemas/versions/2026-11-26/api/discount.schema";
import { PRICING_ORDER_VECTORS } from "@/test-support/pricing-order-vectors";

const save10: DiscountWithAmounts = {
	type: "PERCENTAGE",
	percent_off: 10,
	percent_basis_points: 1_000,
	amount_off: null,
	minimum_amount: 0,
	maximum_discount_amount: 0,
	currency: null,
};

const fixedKes500: DiscountWithAmounts = {
	type: "FIXED_AMOUNT",
	percent_off: null,
	percent_basis_points: null,
	amount_off: 50_000,
	minimum_amount: 0,
	maximum_discount_amount: 0,
	currency: "KES",
};

const cappedPercentKes: DiscountWithAmounts = {
	type: "PERCENTAGE",
	percent_off: 20,
	percent_basis_points: 2_000,
	amount_off: null,
	minimum_amount: 10_000,
	maximum_discount_amount: 25_000,
	currency: "KES",
};

describe("discountAmountsIn", () => {
	test("an unknown currency cannot qualify for a discount", () => {
		expect(discountAmountsIn(save10, "ZZZ")).toBeNull();
		expect(
			discountAmountsIn({ ...fixedKes500, currency: "ZZZ" }, "ZZZ"),
		).toBeNull();
	});
	test("a percent discount with no amounts applies in every currency", () => {
		expect(discountHoldsAmount(save10)).toBe(false);
		expect(discountAmountsIn(save10, "KES")).toEqual({
			type: "PERCENTAGE",
			percent_off: 10,
			percent_basis_points: 1_000,
			amount_off: null,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: null,
		});
		expect(discountAmountsIn(save10, "USD")).toEqual({
			type: "PERCENTAGE",
			percent_off: 10,
			percent_basis_points: 1_000,
			amount_off: null,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: null,
		});
	});

	test("uses the row's own amounts, then a matching option, then null", () => {
		const usdOption = {
			currency: "USD",
			amount_off: 500,
			minimum_amount: 1_000,
			maximum_discount_amount: 500,
		};

		expect(discountAmountsIn(fixedKes500, "KES", [usdOption])).toEqual({
			type: "FIXED_AMOUNT",
			percent_off: null,
			percent_basis_points: null,
			amount_off: 50_000,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: "KES",
		});
		expect(discountAmountsIn(fixedKes500, "USD", [usdOption])).toEqual({
			type: "FIXED_AMOUNT",
			percent_off: null,
			percent_basis_points: null,
			amount_off: 500,
			minimum_amount: 1_000,
			maximum_discount_amount: 500,
			currency: "USD",
		});
		expect(discountAmountsIn(fixedKes500, "USD", [])).toBeNull();
		expect(discountAmountsIn(fixedKes500, "EUR", [usdOption])).toBeNull();
	});

	test("a percent discount with a minimum or maximum requires a matching currency", () => {
		expect(discountHoldsAmount(cappedPercentKes)).toBe(true);
		expect(discountAmountsIn(cappedPercentKes, "KES")).toEqual({
			type: "PERCENTAGE",
			percent_off: 20,
			percent_basis_points: 2_000,
			amount_off: null,
			minimum_amount: 10_000,
			maximum_discount_amount: 25_000,
			currency: "KES",
		});
		expect(discountAmountsIn(cappedPercentKes, "USD")).toBeNull();
		expect(
			discountAmountsIn(cappedPercentKes, "USD", [
				{
					currency: "USD",
					amount_off: null,
					minimum_amount: 1_000,
					maximum_discount_amount: 2_500,
				},
			]),
		).toEqual({
			type: "PERCENTAGE",
			percent_off: 20,
			percent_basis_points: 2_000,
			amount_off: null,
			minimum_amount: 1_000,
			maximum_discount_amount: 2_500,
			currency: "USD",
		});
	});
});

describe("discountCreateColumns", () => {
	test("maps 2026-11-26 inputs to percent_off, amount_off and currency", () => {
		expect(
			discountCreateColumns({
				percent_off: 10,
				minimum_amount: 0,
				maximum_discount_amount: 0,
			}),
		).toEqual({
			type: "PERCENTAGE",
			value: 10,
			percent_off: 10,
			amount_off: null,
			percent_basis_points: 1_000,
			currency: null,
		});
		expect(
			discountCreateColumns({
				percent_off: 12.5,
				currency: "KES",
				minimum_amount: 5_000,
				maximum_discount_amount: 0,
			}),
		).toEqual({
			type: "PERCENTAGE",
			value: 13,
			percent_off: 13,
			amount_off: null,
			percent_basis_points: 1_250,
			currency: "KES",
		});
		expect(
			discountCreateColumns({
				amount_off: 50_000,
				currency: "KES",
				minimum_amount: 0,
				maximum_discount_amount: 0,
			}),
		).toEqual({
			type: "FIXED_AMOUNT",
			value: 50_000,
			percent_off: null,
			amount_off: 50_000,
			percent_basis_points: null,
			currency: "KES",
		});
	});

	test("calculateDiscountAmount reads split columns without reading value", () => {
		expect(
			calculateDiscountAmount(
				{
					type: "PERCENTAGE",
					value: 99,
					percent_off: 10,
					amount_off: null,
					percent_basis_points: null,
					maximum_discount_amount: 0,
				},
				150_000,
			),
		).toBe(15_000);
		expect(
			calculateDiscountAmount(
				{
					type: "FIXED_AMOUNT",
					value: 99,
					percent_off: null,
					amount_off: 50_000,
					percent_basis_points: null,
					maximum_discount_amount: 0,
				},
				150_000,
			),
		).toBe(50_000);
	});
});

describe("frozen pricing-order vectors", () => {
	test.each(PRICING_ORDER_VECTORS)("$name", (vector) => {
		const resolved = discountAmountsIn(vector.discount, vector.currency);
		expect(resolved).not.toBeNull();
		const stack = stackDiscounts(
			vector.lines.map((line) => ({
				amount: line.amount,
				discountable: line.discountable,
			})),
			[
				{
					discount: resolved!,
					eligible: vector.lines.map(() => true),
				},
			],
			"add",
		);
		const pricing = priceInvoiceLines(
			vector.lines.map((line, index) => ({
				amount: line.amount,
				taxRate: line.taxRate,
				taxBehavior: line.taxBehavior,
				discountable: line.discountable,
				lineDiscount: stack.lineDiscounts[index] ?? 0,
			})),
			0,
		);

		expect(pricing).toEqual(vector.expected);
	});
});
