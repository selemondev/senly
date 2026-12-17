import { describe, expect, test } from "vitest";

import type { InvoicePricingLine } from "@/core/db/adapters/internal/adapter-types";
import {
	priceInvoiceLines,
	prorateRemainingPeriod,
} from "@/core/db/adapters/internal/invoice-pricing";
import { calculateDiscountAmount } from "@/core/discounts/stack";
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

describe("invoice integer boundaries", () => {
	test("rejects unsafe totals even when each item fits", () => {
		const max = Number.MAX_SAFE_INTEGER;
		expect(() => priceInvoiceLines([line(max), line(1)], 0)).toThrow(
			/at most 9007199254740991/,
		);
		expect(() => priceInvoiceLines([line(max, 1)], 0)).toThrow(
			/at most 9007199254740991/,
		);
		expect(() => priceInvoiceLines([line(max + 1), line(-1)], 0)).toThrow(
			/at most 9007199254740991/,
		);
		expect(priceInvoiceLines([line(max), line(2), line(-2)], 0).total).toBe(
			max,
		);
	});
});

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

	test("a fractional percentage discount takes its exact share, floored to a whole minor unit", () => {
		expect(calculateDiscountAmount(percent(12.5), 8_000)).toBe(1_000);
		expect(calculateDiscountAmount(percent(12.5), 1_005)).toBe(125);
		expect(calculateDiscountAmount(percent(0.01), 1_000_000)).toBe(100);
		expect(calculateDiscountAmount(percent(99.99), 10_000)).toBe(9_999);
	});

	test("a whole percentage discount takes the same amount as before basis points", () => {
		for (const rate of [1, 7, 10, 16, 33, 50, 100]) {
			for (const base of [1, 3, 99, 1_005, 8_000, 123_457]) {
				expect(calculateDiscountAmount(percent(rate), base)).toBe(
					Math.floor((base * rate) / 100),
				);
			}
		}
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

	test("a 7.5% tax on a 10,000 line is exactly 750", () => {
		expect(priceInvoiceLines([line(10_000, 7.5)], 0)).toEqual({
			lines: [{ amount: 10_000, discount_amount: 0, tax_amount: 750 }],
			subtotal: 10_000,
			discount: 0,
			tax: 750,
			total: 10_750,
		});
	});

	test("a 12.5% discount on an 8,000 line is exactly 1,000", () => {
		const discount = calculateDiscountAmount(
			{ type: "PERCENTAGE", value: 12.5, maximum_discount_amount: null },
			8_000,
		);

		expect(priceInvoiceLines([line(8_000, 16)], discount)).toEqual({
			lines: [{ amount: 8_000, discount_amount: 1_000, tax_amount: 1_120 }],
			subtotal: 8_000,
			discount: 1_000,
			tax: 1_120,
			total: 8_120,
		});
	});

	test("a fractional rate rounds the shared tax half away from zero, like a whole rate", () => {
		expect(taxes([line(10, 7.5)])).toEqual([1]);
		expect(taxes([line(6, 7.5)])).toEqual([0]);
		expect(taxes([line(7, 7.5)])).toEqual([1]);
		expect(taxes([line(-10, 7.5)])).toEqual([-1]);
		expect(taxes([line(1_001, 7.5)])).toEqual([75]);
		expect(taxes([line(333, 7.5), line(333, 7.5), line(333, 7.5)])).toEqual([
			25, 25, 25,
		]);
		expect(taxes([line(100, 7.5), line(100, 7.5), line(101, 7.5)])).toEqual([
			8, 7, 8,
		]);
	});

	test("a fractional rate with two decimals keeps its exact value", () => {
		expect(taxes([line(10_000, 7.55)])).toEqual([755]);
		expect(taxes([line(10_000, 16.5)])).toEqual([1_650]);
		expect(taxes([line(10_000, 0.01)])).toEqual([1]);
	});

	test("whole rates charge the same tax as the percent formula", () => {
		for (const rate of [1, 8, 10, 16, 18, 100]) {
			for (const amount of [1, 3, 99, 333, 1_005, 10_000, 123_457]) {
				const expected = Math.floor((amount * rate + 50) / 100);
				expect(taxes([line(amount, rate)])).toEqual([expected]);
			}
		}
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

		test("the plugin receives the line's tax behavior with its net amount, rate, product, price, currency and customer, and its split is used unchanged", () => {
			const seen: unknown[] = [];
			const pricing = priceInvoiceLines(
				[
					line(2_000, 16, { taxSubject: subject }),
					line(150_000, 16, { taxSubject: subject, taxBehavior: "inclusive" }),
				],
				500,
				lineTax((input) => {
					seen.push(input);
					return { amount: input.amount - 7, taxAmount: 7 };
				}),
			);

			expect(seen).toEqual([
				{
					amount: 1_993,
					taxRate: 16,
					taxBehavior: "exclusive",
					productId: "prod_1",
					priceId: "price_1",
					currency: "KES",
					customerId: "cus_1",
				},
				{
					amount: 149_507,
					taxRate: 16,
					taxBehavior: "inclusive",
					productId: "prod_1",
					priceId: "price_1",
					currency: "KES",
					customerId: "cus_1",
				},
			]);
			expect(pricing.lines.map((l) => l.tax_amount)).toEqual([7, 7]);
			expect(pricing.total).toBe(1_993 + 149_507);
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

	describe("with an inclusive price", () => {
		const inclusive = (amount: number, taxRate: number) =>
			line(amount, taxRate, { taxBehavior: "inclusive" });

		test("KES 1,500 at 16% is KES 1,293.10 net and KES 206.90 VAT, and the total stays KES 1,500.00", () => {
			const pricing = priceInvoiceLines([inclusive(150_000, 16)], 0);

			expect(pricing.lines).toEqual([
				{ amount: 129_310, discount_amount: 0, tax_amount: 20_690 },
			]);
			expect(pricing).toMatchObject({
				subtotal: 129_310,
				tax: 20_690,
				total: 150_000,
			});
		});

		test("a discount comes off the gross, and the customer pays the discounted gross", () => {
			const pricing = priceInvoiceLines([inclusive(150_000, 16)], 15_000);

			expect(pricing.lines).toEqual([
				{ amount: 131_379, discount_amount: 15_000, tax_amount: 18_621 },
			]);
			expect(pricing.total).toBe(135_000);
		});

		test("the net rounds half up to the minor unit, away from zero on credits", () => {
			expect(
				priceInvoiceLines(
					[inclusive(4, 60), inclusive(12, 60), inclusive(-4, 60)],
					0,
				).lines,
			).toEqual([
				{ amount: 3, discount_amount: 0, tax_amount: 1 },
				{ amount: 8, discount_amount: 0, tax_amount: 4 },
				{ amount: -3, discount_amount: 0, tax_amount: -1 },
			]);
		});

		test("exclusive lines beside an inclusive line keep the tax they have today", () => {
			expect(
				taxes([line(999, 16), line(999, 16), inclusive(150_000, 16)]),
			).toEqual([160, 160, 20_690]);
			expect(taxes([line(999, 16), line(999, 16)])).toEqual([160, 160]);
		});

		test("a prorated inclusive line never charges more than its share of the advertised gross", () => {
			const start = new Date(0);
			for (const gross of [1, 3, 99, 1_501, 150_000, 2_147_483_647]) {
				for (const length of [2, 3, 7, 31]) {
					for (let at = 0; at <= length; at += 1) {
						const prorated = prorateRemainingPeriod(
							gross,
							start,
							new Date(length),
							new Date(at),
						);
						const pricing = priceInvoiceLines([inclusive(prorated, 16)], 0);
						expect(pricing.total).toBe(prorated);
						expect(pricing.total * length).toBeLessThanOrEqual(
							gross * (length - at) + length / 2,
						);
						expect(pricing.total).toBeLessThanOrEqual(gross);
					}
				}
			}
		});
	});
});
