import { describe, expect, test } from "vitest";

import { priceInvoiceLines } from "@/core/db/adapters/internal/invoice-pricing";
import {
	refuseDiscountsPastLimit,
	resolveDiscountStacking,
	stackDiscounts,
	validateDiscountStacking,
} from "@/core/discounts/stack";

const fixed = (id: string, value: number) => ({
	id,
	type: "FIXED_AMOUNT",
	value,
	maximum_discount_amount: null,
});
const percent = (id: string, value: number) => ({
	id,
	type: "PERCENTAGE",
	value,
	maximum_discount_amount: null,
});
const line = (amount: number, discountable = true) => ({
	amount,
	discountable,
});

describe("stackDiscounts", () => {
	test("add mode takes each discount in turn: 1000 and 500 off 10000", () => {
		const launch = fixed("launch", 1_000);
		const firstTime = fixed("first", 500);
		const stack = stackDiscounts(
			[line(10_000)],
			[
				{ discount: launch, eligible: [true] },
				{ discount: firstTime, eligible: [true] },
			],
			"add",
		);

		expect(stack.applied.map((entry) => entry.amount)).toEqual([1_000, 500]);
		expect(stack.total).toBe(1_500);
		expect(stack.lineDiscounts).toEqual([1_500]);
	});

	test("add mode applies a percentage to what the earlier discount left", () => {
		const stack = stackDiscounts(
			[line(10_000)],
			[
				{ discount: percent("a", 10), eligible: [true] },
				{ discount: percent("b", 10), eligible: [true] },
			],
			"add",
		);

		expect(stack.applied.map((entry) => entry.amount)).toEqual([1_000, 900]);
	});

	test("add mode never takes more than the lines hold", () => {
		const stack = stackDiscounts(
			[line(1_000)],
			[
				{ discount: fixed("a", 800), eligible: [true] },
				{ discount: fixed("b", 800), eligible: [true] },
			],
			"add",
		);

		expect(stack.applied.map((entry) => entry.amount)).toEqual([800, 200]);
		expect(stack.total).toBe(1_000);
	});

	test("largest mode applies only the discount that takes the most", () => {
		const small = fixed("small", 500);
		const big = fixed("big", 1_000);
		const stack = stackDiscounts(
			[line(10_000)],
			[
				{ discount: small, eligible: [true] },
				{ discount: big, eligible: [true] },
			],
			"largest",
		);

		expect(stack.applied.map((entry) => entry.discount.id)).toEqual(["big"]);
		expect(stack.total).toBe(1_000);
	});

	test("each discount lands only on the lines it is eligible for", () => {
		const stack = stackDiscounts(
			[line(1_000), line(1_000)],
			[
				{ discount: fixed("setup", 300), eligible: [true, false] },
				{ discount: fixed("all", 200), eligible: [true, true] },
			],
			"add",
		);

		expect(stack.lineDiscounts).toEqual([382, 118]);
		expect(stack.lineDiscountedBy.map((entry) => entry?.id)).toEqual([
			"setup",
			"all",
		]);
	});

	test("a cap on one discount cuts its amount", () => {
		const stack = stackDiscounts(
			[line(10_000)],
			[{ discount: fixed("a", 1_000), eligible: [true], maxAmount: 250 }],
			"add",
		);

		expect(stack.total).toBe(250);
	});

	test("a discount that takes nothing is not applied", () => {
		const stack = stackDiscounts(
			[line(1_000, false)],
			[{ discount: fixed("a", 100), eligible: [true] }],
			"add",
		);

		expect(stack.applied).toEqual([]);
	});
});

describe("priceInvoiceLines with a stacked line discount", () => {
	test("taxes each line after the stacked discounts", () => {
		const stack = stackDiscounts(
			[line(10_000)],
			[
				{ discount: fixed("a", 1_000), eligible: [true] },
				{ discount: fixed("b", 500), eligible: [true] },
			],
			"add",
		);
		const pricing = priceInvoiceLines(
			[
				{
					amount: 10_000,
					taxRate: 16,
					discountable: true,
					lineDiscount: stack.lineDiscounts[0] ?? 0,
				},
			],
			0,
		);

		expect(pricing).toMatchObject({
			discount: 1_500,
			tax: 1_360,
			total: 8_500 + 1_360,
		});
	});
});

describe("discount stacking options", () => {
	test("default to one discount", () => {
		expect(resolveDiscountStacking({})).toEqual({
			maxStacked: 1,
			stacking: "add",
		});
	});

	test("refuse a limit outside 1 to 10 and an unknown mode", () => {
		expect(validateDiscountStacking({ maxStacked: 0 })).toMatch(/maxStacked/);
		expect(validateDiscountStacking({ maxStacked: 11 })).toMatch(/maxStacked/);
		expect(validateDiscountStacking({ maxStacked: 1.5 })).toMatch(/maxStacked/);
		// SAFETY: exercising runtime rejection of an unsupported stacking mode.
		const unsupportedMode = "both" as never;
		expect(validateDiscountStacking({ stacking: unsupportedMode })).toMatch(
			/stacking/,
		);
		expect(
			validateDiscountStacking({ maxStacked: 3, stacking: "largest" }),
		).toBe(null);
	});

	test("refuse a list past the limit and a repeated discount", () => {
		const config = { maxStacked: 2, stacking: "add" as const };
		expect(() =>
			refuseDiscountsPastLimit(["a", "b"], config, "discounts"),
		).not.toThrow();
		expect(() =>
			refuseDiscountsPastLimit(["a", "b", "c"], config, "discounts"),
		).toThrow(/At most 2 discounts/);
		expect(() =>
			refuseDiscountsPastLimit(["a", "a"], config, "discounts"),
		).toThrow(/only once/);
		expect(() =>
			refuseDiscountsPastLimit(
				["a", "b"],
				{ maxStacked: 1, stacking: "add" },
				"discounts",
			),
		).toThrow(/Only one discount/);
	});
});
