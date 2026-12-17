import { Discount, DiscountDuration } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { priceCheckoutLines as priceStacked } from "@/core/checkout/session-discount";
import type { LineTaxCalculator } from "@/core/ledger/tax-allocation";
import type { DiscountResponse } from "@/core/schemas";
import type { CheckoutSessionLineAmount } from "@/core/types/context";

const CUSTOMER = { customerId: "cus_01923f3a-7c2e-7000-8000-000000000001" };

const priceCheckoutLines = (
	lines: CheckoutSessionLineAmount[],
	discount: DiscountResponse | null,
	eligible: boolean[] | undefined,
	options: Omit<Parameters<typeof priceStacked>[2], "stacking">,
	stacking: "add" | "largest" = "add",
) =>
	priceStacked(
		lines,
		discount
			? [
					{
						discount,
						discount_code_id: null,
						eligible: eligible ?? lines.map(() => true),
					},
				]
			: [],
		{ ...options, stacking },
	);

const line = (
	amount: number,
	taxRate = 0,
	extra: Partial<CheckoutSessionLineAmount> = {},
): CheckoutSessionLineAmount => ({
	price_id: "price_01923f3a-7c2e-7000-8000-000000000010",
	description: "Plan",
	type: "ONE_TIME",
	currency: "KES",
	quantity: 1,
	unit_amount: amount,
	price_amount: amount,
	amount,
	tax_amount: 0,
	tax_rate: taxRate,
	product_id: "prod_01923f3a-7c2e-7000-8000-000000000020",
	trial_period_days: null,
	...extra,
});

const discount = (
	type: Discount,
	value: number,
	maximum = 0,
): DiscountResponse => ({
	id: "disc_01923f3a-7c2e-7000-8000-000000000030",
	object: "discount",
	code: "SAVE",
	name: null,
	description: null,
	type,
	percent_off: type === Discount.PERCENTAGE ? value : null,
	amount_off: type === Discount.FIXED_AMOUNT ? value : null,
	currency: type === Discount.FIXED_AMOUNT || maximum > 0 ? "KES" : null,
	minimum_amount: 0,
	maximum_discount_amount: maximum,
	currency_options: {},
	max_uses: null,
	max_uses_per_customer: 1,
	times_redeemed: 0,
	duration: DiscountDuration.ONCE,
	duration_in_months: null,
	starts_at: null,
	expires_at: null,
	applies_to_all_products: true,
	applies_to_all_prices: true,
	applies_to_all_customers: true,
	first_time_customer_only: false,
	active: true,
	valid: true,
	metadata: {},
	created_at: 0,
	updated_at: null,
});

describe("priceCheckoutLines", () => {
	test("no lines price to zero totals", () => {
		expect(
			priceCheckoutLines(
				[],
				discount(Discount.PERCENTAGE, 10),
				undefined,
				CUSTOMER,
			),
		).toEqual({
			lines: [],
			subtotal: 0,
			discount: 0,
			net: 0,
			tax: 0,
			total: 0,
			discounts: [],
		});
	});

	test("one line with no discount charges price plus tax", () => {
		const totals = priceCheckoutLines(
			[line(10_000, 16)],
			null,
			undefined,
			CUSTOMER,
		);

		expect(totals).toMatchObject({
			subtotal: 10_000,
			discount: 0,
			net: 10_000,
			tax: 1_600,
			total: 11_600,
		});
		expect(totals.lines[0]).toMatchObject({
			discount_amount: 0,
			tax_amount: 1_600,
			amount: 10_000,
		});
	});

	test("a percentage discount comes off before tax", () => {
		const totals = priceCheckoutLines(
			[line(10_000, 16)],
			discount(Discount.PERCENTAGE, 20),
			undefined,
			CUSTOMER,
		);

		expect(totals).toMatchObject({
			discount: 2_000,
			net: 8_000,
			tax: 1_280,
			total: 9_280,
		});
	});

	test("a fixed discount over lines at one rate splits by largest remainder and rounds the shared tax once", () => {
		const totals = priceCheckoutLines(
			[line(3_333, 16), line(3_333, 16), line(3_333, 16)],
			discount(Discount.FIXED_AMOUNT, 1_000),
			undefined,
			CUSTOMER,
		);

		expect(totals.lines.map((l) => l.discount_amount)).toEqual([334, 333, 333]);
		expect(totals.lines.map((l) => l.tax_amount)).toEqual([480, 480, 480]);
		expect(totals).toMatchObject({
			subtotal: 9_999,
			discount: 1_000,
			net: 8_999,
			tax: 1_440,
			total: 10_439,
		});
	});

	test("an ineligible line takes no discount and stays out of the discount base, while lines at other rates keep their own tax", () => {
		const totals = priceCheckoutLines(
			[line(1_000, 16), line(1_000, 0), line(1_000, 8)],
			discount(Discount.FIXED_AMOUNT, 300),
			[true, false, false],
			CUSTOMER,
		);

		expect(totals.lines.map((l) => l.discount_amount)).toEqual([300, 0, 0]);
		expect(totals.lines.map((l) => l.tax_amount)).toEqual([112, 0, 80]);
		expect(totals.total).toBe(3_000 - 300 + 192);
	});

	test("a discount larger than the base is cut to the base and the total is 0", () => {
		const totals = priceCheckoutLines(
			[line(1_000, 16)],
			discount(Discount.FIXED_AMOUNT, 5_000),
			undefined,
			CUSTOMER,
		);

		expect(totals).toMatchObject({ discount: 1_000, net: 0, tax: 0, total: 0 });
	});

	test("a maximum_discount_amount caps a percentage discount", () => {
		const totals = priceCheckoutLines(
			[line(10_000)],
			discount(Discount.PERCENTAGE, 50, 1_200),
			undefined,
			CUSTOMER,
		);

		expect(totals.discount).toBe(1_200);
	});

	test("percentage discounts floor and tax rounds a half away from zero", () => {
		expect(
			priceCheckoutLines(
				[line(5)],
				discount(Discount.PERCENTAGE, 50),
				undefined,
				CUSTOMER,
			).discount,
		).toBe(2);
		expect(
			priceCheckoutLines([line(50, 1)], null, undefined, CUSTOMER).tax,
		).toBe(1);
		expect(
			priceCheckoutLines([line(49, 1)], null, undefined, CUSTOMER).tax,
		).toBe(0);
	});

	test("a zero-price line pays nothing and takes no discount", () => {
		const totals = priceCheckoutLines(
			[line(0, 16), line(1_000, 16)],
			discount(Discount.FIXED_AMOUNT, 100),
			undefined,
			CUSTOMER,
		);

		expect(totals.lines.map((l) => l.discount_amount)).toEqual([0, 100]);
	});

	describe("with a calculateLineTax plugin", () => {
		const vatInclusive: LineTaxCalculator = ({ amount, taxRate }) => {
			const taxAmount = Math.round((amount * taxRate) / (100 + taxRate));
			return { amount: amount - taxAmount, taxAmount };
		};

		test("the plugin taxes each line's net after discount and the total equals that net", () => {
			const totals = priceCheckoutLines(
				[line(11_600, 16)],
				discount(Discount.FIXED_AMOUNT, 1_000),
				undefined,
				{ ...CUSTOMER, lineTax: vatInclusive },
			);

			expect(totals.tax).toBe(1_462);
			expect(totals.total).toBe(10_600);
			expect(totals.net).toBe(totals.subtotal - totals.discount);
		});

		test("the plugin receives the product, price and currency of the line and the customer", () => {
			const seen: unknown[] = [];
			priceCheckoutLines([line(2_000, 16)], null, undefined, {
				...CUSTOMER,
				lineTax: (input) => {
					seen.push(input);
					return { amount: input.amount, taxAmount: 0 };
				},
			});

			expect(seen).toEqual([
				expect.objectContaining({
					amount: 2_000,
					taxRate: 16,
					currency: "KES",
					productId: expect.stringMatching(/^prod_/),
					priceId: "price_01923f3a-7c2e-7000-8000-000000000010",
					customerId: expect.stringMatching(/^cus_/),
				}),
			]);
		});

		test("without a plugin the same lines are taxed exclusive at the product rate", () => {
			expect(
				priceCheckoutLines([line(11_600, 16)], null, undefined, CUSTOMER).total,
			).toBe(11_600 + 1_856);
		});
	});
});
