import { describe, expect, test } from "vitest";

import {
	type PriceTierWithOptions,
	type PriceWithCurrencyOptions,
	priceAmountIn,
} from "@/core/prices/currency-options";
import { partialFake } from "@/test-support/partial-fake";

const flatPrice = (
	overrides: Partial<PriceWithCurrencyOptions> = {},
): PriceWithCurrencyOptions => ({
	model: "FLAT",
	currency: "KES",
	unit_amount: 150_000,
	billing_threshold_amount_gte: null,
	currency_options: [],
	...overrides,
});

const tieredPrice = (
	overrides: Partial<Omit<PriceWithCurrencyOptions, "tiers">> & {
		tiers?: PriceTierWithOptions[];
	} = {},
): PriceWithCurrencyOptions =>
	partialFake<PriceWithCurrencyOptions>({
		model: "TIERED",
		currency: "KES",
		unit_amount: 0,
		billing_threshold_amount_gte: 500_000,
		tiers: [
			{
				id: 1,
				up_to: 100,
				unit_amount: 1_000,
				flat_amount: 0,
				currency: "KES",
			},
			{
				id: 2,
				up_to: null,
				unit_amount: 800,
				flat_amount: 5_000,
				currency: "KES",
			},
		],
		currency_options: [],
		tier_currency_options: [],
		...overrides,
	});

describe("priceAmountIn", () => {
	test("an unknown code cannot resolve a stored amount", () => {
		expect(priceAmountIn(flatPrice({ currency: "ZZZ" }), "ZZZ")).toBeNull();
	});
	test("returns the price's own amount when the currency matches", () => {
		const price = flatPrice({
			billing_threshold_amount_gte: 100_000,
			currency_options: [
				{
					currency: "USD",
					unit_amount: 1_500,
					billing_threshold_amount_gte: 10_000,
				},
			],
		});

		expect(priceAmountIn(price, "KES")).toEqual({
			kind: "unit",
			currency: "KES",
			unit_amount: 150_000,
			billing_threshold_amount_gte: 100_000,
		});
	});

	test("returns the matching currency option when the price has one", () => {
		const price = flatPrice({
			billing_threshold_amount_gte: 100_000,
			currency_options: [
				{
					currency: "USD",
					unit_amount: 1_500,
					billing_threshold_amount_gte: 2_500,
				},
				{
					currency: "EUR",
					unit_amount: 1_400,
					billing_threshold_amount_gte: null,
				},
			],
		});

		expect(priceAmountIn(price, "USD")).toEqual({
			kind: "unit",
			currency: "USD",
			unit_amount: 1_500,
			billing_threshold_amount_gte: 2_500,
		});
		expect(priceAmountIn(price, "EUR")).toEqual({
			kind: "unit",
			currency: "EUR",
			unit_amount: 1_400,
			billing_threshold_amount_gte: null,
		});
	});

	test("returns null when no own amount or option exists, never another currency's", () => {
		const price = flatPrice({
			currency_options: [
				{
					currency: "USD",
					unit_amount: 1_500,
					billing_threshold_amount_gte: null,
				},
			],
		});

		expect(priceAmountIn(price, "GBP")).toBeNull();
		expect(priceAmountIn(price, "kes")).toBeNull();
		expect(
			priceAmountIn(
				flatPrice({
					currency_options: [
						{
							currency: "USD",
							unit_amount: null,
							billing_threshold_amount_gte: 2_500,
						},
					],
				}),
				"USD",
			),
		).toBeNull();
	});

	test("returns own tiers for a tiered price in its own currency", () => {
		expect(priceAmountIn(tieredPrice(), "KES")).toEqual({
			kind: "tiered",
			currency: "KES",
			billing_threshold_amount_gte: 500_000,
			tiers: [
				{
					id: 1,
					up_to: 100,
					unit_amount: 1_000,
					flat_amount: 0,
					currency: "KES",
				},
				{
					id: 2,
					up_to: null,
					unit_amount: 800,
					flat_amount: 5_000,
					currency: "KES",
				},
			],
		});
	});

	test("a finite prefix cannot price a volume purchase even within the first tier", () => {
		const price = tieredPrice({
			model: "VOLUME",
			tiers: [
				{
					id: 1,
					up_to: 100,
					unit_amount: 500,
					flat_amount: 0,
					currency: "KES",
				},
			],
		});
		expect(priceAmountIn(price, "KES")).toBeNull();
	});

	test("returns tiered option amounts only when every tier has an entry for the currency", () => {
		const complete = tieredPrice({
			currency_options: [
				{
					currency: "USD",
					unit_amount: null,
					billing_threshold_amount_gte: 5_000,
				},
			],
			tier_currency_options: [
				{ price_tier_id: 1, currency: "USD", unit_amount: 10, flat_amount: 0 },
				{ price_tier_id: 2, currency: "USD", unit_amount: 8, flat_amount: 50 },
			],
		});

		expect(priceAmountIn(complete, "USD")).toEqual({
			kind: "tiered",
			currency: "USD",
			billing_threshold_amount_gte: 5_000,
			tiers: [
				{ id: 1, up_to: 100, unit_amount: 10, flat_amount: 0, currency: "USD" },
				{
					id: 2,
					up_to: null,
					unit_amount: 8,
					flat_amount: 50,
					currency: "USD",
				},
			],
		});

		const missingOneTier = tieredPrice({
			tier_currency_options: [
				{ price_tier_id: 1, currency: "USD", unit_amount: 10, flat_amount: 0 },
			],
		});
		expect(priceAmountIn(missingOneTier, "USD")).toBeNull();
		expect(priceAmountIn(tieredPrice({ tiers: [] }), "KES")).toBeNull();
	});

	test("supports inline tier currency_options and VOLUME models", () => {
		const volume = tieredPrice({
			model: "VOLUME",
			tiers: [
				{
					id: 10,
					up_to: 50,
					unit_amount: 2_000,
					flat_amount: 0,
					currency: "KES",
					currency_options: [
						{ currency: "USD", unit_amount: 20, flat_amount: 0 },
					],
				},
				{
					id: 11,
					up_to: null,
					unit_amount: 1_500,
					flat_amount: 1_000,
					currency: "KES",
					currency_options: [
						{ currency: "USD", unit_amount: 15, flat_amount: 10 },
					],
				},
			],
		});

		expect(priceAmountIn(volume, "USD")).toEqual({
			kind: "tiered",
			currency: "USD",
			billing_threshold_amount_gte: null,
			tiers: [
				{ id: 10, up_to: 50, unit_amount: 20, flat_amount: 0, currency: "USD" },
				{
					id: 11,
					up_to: null,
					unit_amount: 15,
					flat_amount: 10,
					currency: "USD",
				},
			],
		});
		expect(priceAmountIn(volume, "EUR")).toBeNull();
	});
});
