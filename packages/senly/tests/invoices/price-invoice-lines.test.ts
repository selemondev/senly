import { describe, expect, test } from "vitest";

import {
	calculateDiscountAmount,
	priceInvoiceLines,
	type InvoicePricingLine,
} from "@/core/db/adapters/internal-adapter";
import type { LineTaxCalculator } from "@/core/ledger/tax-allocation";

const line = (
	amount: number,
	taxRate = 0,
	extra: Partial<InvoicePricingLine> = {},
): InvoicePricingLine => ({ amount, taxRate, discountable: true, ...extra });

const taxes = (lines: InvoicePricingLine[], discount = 0) =>
	priceInvoiceLines(lines, discount).lines.map((l) => l.tax_amount);

const discounts = (lines: InvoicePricingLine[], discount: number) =>
	priceInvoiceLines(lines, discount).lines.map((l) => l.discount_amount);

describe("calculateDiscountAmount", () => {
	const percent = (value: number, maximum: number | null = null) => ({
		type: "PERCENTAGE",
		value,
		maximum_discount_amount: maximum,
	});
	const fixed = (value: number, maximum: number | null = null) => ({
		type: "FIXED_AMOUNT",
		value,
		maximum_discount_amount: maximum,
	});

	test("a percentage discount floors the fraction of a shilling", () => {
		expect(calculateDiscountAmount(percent(10), 1_005)).toBe(100);
		expect(calculateDiscountAmount(percent(50), 101)).toBe(50);
		expect(calculateDiscountAmount(percent(15), 3)).toBe(0);
		expect(calculateDiscountAmount(percent(100), 777)).toBe(777);
	});

	test("a fixed discount larger than the base is cut to the base", () => {
		expect(calculateDiscountAmount(fixed(500), 300)).toBe(300);
		expect(calculateDiscountAmount(fixed(500), 800)).toBe(500);
	});

	test("maximum_discount_amount caps both types and 0 or null means no cap", () => {
		expect(calculateDiscountAmount(percent(50, 3_000), 10_000)).toBe(3_000);
		expect(calculateDiscountAmount(fixed(5_000, 2_000), 10_000)).toBe(2_000);
		expect(calculateDiscountAmount(percent(50, 0), 10_000)).toBe(5_000);
		expect(calculateDiscountAmount(percent(50, null), 10_000)).toBe(5_000);
	});

	test("an empty, zero or negative base gives no discount", () => {
		expect(calculateDiscountAmount(percent(50), 0)).toBe(0);
		expect(calculateDiscountAmount(fixed(500), -100)).toBe(0);
	});

	test("a negative discount value never raises the price", () => {
		expect(calculateDiscountAmount(fixed(-500), 1_000)).toBe(0);
	});
});

describe("priceInvoiceLines", () => {
	test("no lines price to zero totals", () => {
		expect(priceInvoiceLines([], 500)).toEqual({
			lines: [],
			subtotal: 0,
			discount: 0,
			tax: 0,
			total: 0,
		});
	});

	test("one line carries its tax and discount into the total", () => {
		expect(priceInvoiceLines([line(10_000, 16)], 1_000)).toEqual({
			lines: [{ amount: 10_000, discount_amount: 1_000, tax_amount: 1_440 }],
			subtotal: 10_000,
			discount: 1_000,
			tax: 1_440,
			total: 10_440,
		});
	});

	test("lines at one rate share the rounded tax of their sum, so no cent is lost to per-line rounding", () => {
		const pricing = priceInvoiceLines(
			[line(333, 16), line(333, 16), line(333, 16)],
			0,
		);

		expect(pricing.lines.map((l) => l.tax_amount)).toEqual([54, 53, 53]);
		expect(pricing.tax).toBe(160);
		expect(pricing.total).toBe(999 + 160);
	});

	test("lines at different rates are taxed at their own rate", () => {
		const pricing = priceInvoiceLines(
			[line(1_000, 16), line(1_000, 8), line(1_000, 0)],
			0,
		);

		expect(pricing.lines.map((l) => l.tax_amount)).toEqual([160, 80, 0]);
		expect(pricing.total).toBe(3_240);
	});

	test("a discount larger than the discountable base is cut to the base and leaves nothing to tax", () => {
		const pricing = priceInvoiceLines([line(1_000, 16), line(500, 16)], 5_000);

		expect(pricing.discount).toBe(1_500);
		expect(pricing.lines.map((l) => l.discount_amount)).toEqual([1_000, 500]);
		expect(pricing.tax).toBe(0);
		expect(pricing.total).toBe(0);
	});

	test("a negative discount amount applies no discount", () => {
		expect(priceInvoiceLines([line(1_000)], -50).discount).toBe(0);
	});

	test("the discount splits by largest remainder and always adds up to the discount applied", () => {
		expect(discounts([line(600), line(400)], 101)).toEqual([61, 40]);
		expect(discounts([line(100), line(100), line(100)], 100)).toEqual([
			34, 33, 33,
		]);
		expect(
			discounts([line(100), line(100), line(100)], 100).reduce((a, b) => a + b),
		).toBe(100);
	});

	test("lines that are not discountable and credit lines take no discount and are left out of the base", () => {
		expect(
			discounts([line(1_000, 0, { discountable: false }), line(1_000)], 500),
		).toEqual([0, 500]);
		expect(discounts([line(1_000), line(-200)], 100)).toEqual([100, 0]);
	});

	test("tax rounds a half shilling away from zero, for charges and for credits", () => {
		expect(taxes([line(50, 1)])).toEqual([1]);
		expect(taxes([line(-50, 1)])).toEqual([-1]);
		expect(taxes([line(49, 1)])).toEqual([0]);
		expect(taxes([line(150, 1)])).toEqual([2]);
	});

	test("tax applies to the amount left after the discount", () => {
		expect(taxes([line(1_000, 16)], 500)).toEqual([80]);
	});

	test("fixedTax is used as given and fixedShift is taken off the line amount", () => {
		const pricing = priceInvoiceLines(
			[line(1_000, 16, { fixedTax: 7, fixedShift: 7 })],
			0,
		);

		expect(pricing.lines).toEqual([
			{ amount: 993, discount_amount: 0, tax_amount: 7 },
		]);
		expect(pricing.total).toBe(1_000);
	});

	test("totals above the safe integer range for one line's tax are refused", () => {
		expect(() =>
			priceInvoiceLines([line(Number.MAX_SAFE_INTEGER, 1_000_000)], 0),
		).toThrow(/at most 9007199254740991/);
	});

	describe("with a calculateLineTax plugin", () => {
		const subject = {
			productId: "prod_1",
			priceId: "price_1",
			currency: "KES",
		};
		const vatInclusive: LineTaxCalculator = ({ amount, taxRate }) => {
			const taxAmount = Math.round((amount * taxRate) / (100 + taxRate));
			return { amount: amount - taxAmount, taxAmount };
		};
		const lineTax = (calculator: LineTaxCalculator) => ({
			calculator,
			customerId: "cus_1",
		});

		test("a VAT-inclusive plugin splits the net after discount into price and tax, so the total equals the net", () => {
			const pricing = priceInvoiceLines(
				[line(11_600, 16, { taxSubject: subject })],
				1_000,
				lineTax(vatInclusive),
			);

			expect(pricing.lines).toEqual([
				{ amount: 10_138, discount_amount: 1_000, tax_amount: 1_462 },
			]);
			expect(pricing.total).toBe(10_600);
		});

		test("the plugin receives the line's net amount, rate, product, price, currency and customer", () => {
			const seen: unknown[] = [];
			priceInvoiceLines(
				[line(2_000, 16, { taxSubject: subject })],
				500,
				lineTax((input) => {
					seen.push(input);
					return { amount: input.amount, taxAmount: 0 };
				}),
			);

			expect(seen).toEqual([
				{
					amount: 1_500,
					taxRate: 16,
					productId: "prod_1",
					priceId: "price_1",
					currency: "KES",
					customerId: "cus_1",
				},
			]);
		});

		test("a line without a tax subject and a line with fixedTax skip the plugin and use the rate", () => {
			const pricing = priceInvoiceLines(
				[
					line(1_000, 16),
					line(1_000, 16, { taxSubject: subject, fixedTax: 5 }),
				],
				0,
				lineTax(() => {
					throw new Error("plugin must not run");
				}),
			);

			expect(pricing.lines.map((l) => l.tax_amount)).toEqual([160, 5]);
		});

		test("a plugin result larger than the line is refused as INVALID_LINE_TAX", () => {
			expect(() =>
				priceInvoiceLines(
					[line(1_000, 16, { taxSubject: subject })],
					0,
					lineTax(() => ({ amount: 1_000, taxAmount: 2_000 })),
				),
			).toThrow(expect.objectContaining({ errorCode: "INVALID_LINE_TAX" }));
		});

		test("an empty line list never calls the plugin", () => {
			expect(
				priceInvoiceLines(
					[],
					100,
					lineTax(() => {
						throw new Error("plugin must not run");
					}),
				).total,
			).toBe(0);
		});
	});
});
