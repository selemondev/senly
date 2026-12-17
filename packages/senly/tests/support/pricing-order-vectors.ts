import type { TaxBehavior } from "@senly/shared";

import type { DiscountWithAmounts } from "@/core/discounts/currency-options";

export type PricingOrderVector = {
	name: string;
	currency: "KES" | "USD";
	lines: ReadonlyArray<{
		amount: number;
		taxRate: number;
		taxBehavior: `${TaxBehavior}`;
		discountable: boolean;
	}>;
	discount: DiscountWithAmounts & { code: string };
	expected: {
		subtotal: number;
		discount: number;
		tax: number;
		total: number;
		lines: ReadonlyArray<{
			amount: number;
			discount_amount: number;
			tax_amount: number;
		}>;
	};
};

export const PRO_PLAN_KES_SAVE10_VECTOR: PricingOrderVector = {
	name: "Pro plan KES 1,500 exclusive 16% VAT with SAVE10",
	currency: "KES",
	lines: [
		{
			amount: 150_000,
			taxRate: 16,
			taxBehavior: "exclusive",
			discountable: true,
		},
	],
	discount: {
		code: "SAVE10",
		type: "PERCENTAGE",
		percent_off: 10,
		percent_basis_points: 1_000,
		amount_off: null,
		minimum_amount: 0,
		maximum_discount_amount: 0,
		currency: null,
	},
	expected: {
		subtotal: 150_000,
		discount: 15_000,
		tax: 21_600,
		total: 156_600,
		lines: [{ amount: 150_000, discount_amount: 15_000, tax_amount: 21_600 }],
	},
};

export const PRICING_ORDER_VECTORS: readonly PricingOrderVector[] = [
	PRO_PLAN_KES_SAVE10_VECTOR,
	{
		name: "Pro plan KES 1,500 inclusive 16% VAT with SAVE10",
		currency: "KES",
		lines: [
			{
				amount: 150_000,
				taxRate: 16,
				taxBehavior: "inclusive",
				discountable: true,
			},
		],
		discount: {
			code: "SAVE10",
			type: "PERCENTAGE",
			percent_off: 10,
			percent_basis_points: 1_000,
			amount_off: null,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: null,
		},
		expected: {
			subtotal: 131_379,
			discount: 15_000,
			tax: 18_621,
			total: 135_000,
			lines: [{ amount: 131_379, discount_amount: 15_000, tax_amount: 18_621 }],
		},
	},
	{
		name: "Pro plan KES 1,500 exclusive 16% VAT with KES 500 fixed discount",
		currency: "KES",
		lines: [
			{
				amount: 150_000,
				taxRate: 16,
				taxBehavior: "exclusive",
				discountable: true,
			},
		],
		discount: {
			code: "OFF500",
			type: "FIXED_AMOUNT",
			percent_off: null,
			percent_basis_points: null,
			amount_off: 50_000,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: "KES",
		},
		expected: {
			subtotal: 150_000,
			discount: 50_000,
			tax: 16_000,
			total: 116_000,
			lines: [{ amount: 150_000, discount_amount: 50_000, tax_amount: 16_000 }],
		},
	},
	{
		name: "Pro plan USD 15.00 exclusive 8.25% tax with SAVE10",
		currency: "USD",
		lines: [
			{
				amount: 1_500,
				taxRate: 8.25,
				taxBehavior: "exclusive",
				discountable: true,
			},
		],
		discount: {
			code: "SAVE10",
			type: "PERCENTAGE",
			percent_off: 10,
			percent_basis_points: 1_000,
			amount_off: null,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: null,
		},
		expected: {
			subtotal: 1_500,
			discount: 150,
			tax: 111,
			total: 1_461,
			lines: [{ amount: 1_500, discount_amount: 150, tax_amount: 111 }],
		},
	},
	{
		name: "Pro plan USD 19.99 exclusive 8.5% tax with USD 5.00 fixed discount",
		currency: "USD",
		lines: [
			{
				amount: 1_999,
				taxRate: 8.5,
				taxBehavior: "exclusive",
				discountable: true,
			},
		],
		discount: {
			code: "USD5",
			type: "FIXED_AMOUNT",
			percent_off: null,
			percent_basis_points: null,
			amount_off: 500,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: "USD",
		},
		expected: {
			subtotal: 1_999,
			discount: 500,
			tax: 127,
			total: 1_626,
			lines: [{ amount: 1_999, discount_amount: 500, tax_amount: 127 }],
		},
	},
	{
		name: "Three USD lines at 8.25% exclusive with capped 50% discount",
		currency: "USD",
		lines: [
			{
				amount: 333,
				taxRate: 8.25,
				taxBehavior: "exclusive",
				discountable: true,
			},
			{
				amount: 333,
				taxRate: 8.25,
				taxBehavior: "exclusive",
				discountable: true,
			},
			{
				amount: 333,
				taxRate: 8.25,
				taxBehavior: "exclusive",
				discountable: true,
			},
		],
		discount: {
			code: "HALF200",
			type: "PERCENTAGE",
			percent_off: 50,
			percent_basis_points: 5_000,
			amount_off: null,
			minimum_amount: 0,
			maximum_discount_amount: 200,
			currency: "USD",
		},
		expected: {
			subtotal: 999,
			discount: 200,
			tax: 66,
			total: 865,
			lines: [
				{ amount: 333, discount_amount: 67, tax_amount: 22 },
				{ amount: 333, discount_amount: 67, tax_amount: 22 },
				{ amount: 333, discount_amount: 66, tax_amount: 22 },
			],
		},
	},
];
