import { ApiError } from "@senly/errors";
import {
	CheckoutSessionStatus,
	type Currency,
	parseCurrency,
} from "@senly/shared";
import * as z from "zod";

import { now } from "@/core/context/clock";
import {
	exactUsageAmount,
	meteredLineAmount,
} from "@/core/db/adapters/internal/usage-math";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { requireDiscountAmountsIn } from "@/core/discounts/currency-options";
import { sessionDiscountRefs } from "@/core/discounts/stored-stack";
import {
	priceAmountIn,
	priceFromRows,
	type PriceWithCurrencyOptions,
} from "@/core/prices/currency-options";
import { publishedCurrencySchema } from "@/core/schemas/versions/2026-11-26/api/published-currency";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type {
	DbCheckoutSession,
	DbCheckoutSessionLineItem,
	DbDiscount,
	DbPrice,
	DbPriceCurrencyOption,
	DbPriceTier,
	DbPriceTierCurrencyOption,
} from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import type { Metadata } from "@/core/utils/metadata";

const CURRENCY_SWITCH_COUNT_KEY = "_senly_currency_switch_count";
const DAYS_UNTIL_DUE_KEY = "_senly_days_until_due";
const TRACKED_DISCOUNT_REDEMPTIONS_KEY = "_senly_discount_redemption_ids";

const switchCountSchema = z
	.looseObject({
		[CURRENCY_SWITCH_COUNT_KEY]: z.number().int().nonnegative().catch(0),
	})
	.catch({ [CURRENCY_SWITCH_COUNT_KEY]: 0 });

const daysUntilDueSchema = z
	.looseObject({
		[DAYS_UNTIL_DUE_KEY]: z.number().int().positive().optional(),
	})
	.catch({});

const trackedRedemptionIdsSchema = z
	.looseObject({
		[TRACKED_DISCOUNT_REDEMPTIONS_KEY]: z.array(z.string()).catch([]),
	})
	.catch({ [TRACKED_DISCOUNT_REDEMPTIONS_KEY]: [] });

export const readCurrencySwitchCount = (
	metadata: Metadata | null | undefined,
): number => switchCountSchema.parse(metadata ?? {})[CURRENCY_SWITCH_COUNT_KEY];

export const withCurrencySwitchCount = (
	metadata: Metadata,
	count: number,
): Metadata => ({
	...metadata,
	[CURRENCY_SWITCH_COUNT_KEY]: count,
});

export const readCheckoutDaysUntilDue = (
	metadata: Metadata | null | undefined,
): number | null =>
	daysUntilDueSchema.parse(metadata ?? {})[DAYS_UNTIL_DUE_KEY] ?? null;

export const withCheckoutDaysUntilDue = (
	metadata: Metadata,
	daysUntilDue: number | null | undefined,
): Metadata =>
	daysUntilDue === null || daysUntilDue === undefined
		? metadata
		: { ...metadata, [DAYS_UNTIL_DUE_KEY]: daysUntilDue };

export const readTrackedDiscountRedemptionIds = (
	metadata: Metadata | null | undefined,
): string[] =>
	trackedRedemptionIdsSchema.parse(metadata ?? {})[
		TRACKED_DISCOUNT_REDEMPTIONS_KEY
	];

export const withTrackedDiscountRedemptionIds = (
	metadata: Metadata,
	ids: readonly string[],
): Metadata => ({
	...metadata,
	[TRACKED_DISCOUNT_REDEMPTIONS_KEY]: [...new Set(ids.map(stripPrefix))],
});

const lineAmountInCurrency = (
	price: DbPrice,
	priceInput: PriceWithCurrencyOptions,
	quantity: number,
	currency: Currency,
): number | null => {
	const resolved = priceAmountIn(priceInput, currency);
	if (!resolved) return null;
	if (resolved.kind === "tiered") {
		const tiers: DbPriceTier[] = resolved.tiers.map((tier) => ({
			id: tier.id,
			price_id: price.id,
			up_to: tier.up_to,
			unit_amount: tier.unit_amount,
			flat_amount: tier.flat_amount,
			currency,
		}));
		return meteredLineAmount(price, quantity, tiers).amount;
	}
	const resolvedPrice: DbPrice = {
		...price,
		unit_amount: resolved.unit_amount,
		currency,
	};
	if (price.model === "PACKAGE") {
		return meteredLineAmount(resolvedPrice, quantity, []).amount;
	}
	return exactUsageAmount(
		resolved.unit_amount * quantity,
		`Price ${price.id} line amount`,
	);
};

const offersAlternateCurrencies = (
	session: DbCheckoutSession,
	lineItems: readonly DbCheckoutSessionLineItem[],
) =>
	lineItems.length > 0 &&
	session.status === CheckoutSessionStatus.OPEN &&
	session.expires_at.getTime() > now().getTime();

export interface CheckoutPriceRows {
	prices: DbPrice[];
	options: DbPriceCurrencyOption[];
	tiers: DbPriceTier[];
	tierOptions: DbPriceTierCurrencyOption[];
}

const loadCheckoutPriceRows = async (
	adapter: DBAdapter | DBTransactionAdapter,
	priceIds: readonly string[],
): Promise<CheckoutPriceRows> => {
	const { findMany } = getAdapterOperations(adapter);
	const prices = await findMany(
		"prices",
		[{ field: "id", value: [...priceIds], operator: "in" }],
		{ limit: priceIds.length },
	);
	const options = await findMany("price_currency_options", [
		{ field: "price_id", value: [...priceIds], operator: "in" },
	]);
	const tieredPriceIds = prices
		.filter((price) => price.model === "TIERED" || price.model === "VOLUME")
		.map((price) => price.id);
	const tiers =
		tieredPriceIds.length > 0
			? await findMany("price_tiers", [
					{ field: "price_id", value: tieredPriceIds, operator: "in" },
				])
			: [];
	const tierOptions =
		tiers.length > 0
			? await findMany("price_tier_currency_options", [
					{
						field: "price_tier_id",
						value: tiers.map((tier) => tier.id),
						operator: "in",
					},
				])
			: [];
	return { prices, options, tiers, tierOptions };
};

/** Loads the price rows of every session that can offer another currency, once for the whole page. */
export const loadCheckoutSessionsPriceRows = async (
	adapter: DBAdapter | DBTransactionAdapter,
	sessions: readonly {
		session: DbCheckoutSession;
		lineItems: readonly DbCheckoutSessionLineItem[];
	}[],
): Promise<CheckoutPriceRows | null> => {
	const priceIds = [
		...new Set(
			sessions.flatMap(({ session, lineItems }) =>
				offersAlternateCurrencies(session, lineItems)
					? lineItems.map((item) => item.price_id)
					: [],
			),
		),
	];
	return priceIds.length > 0 ? loadCheckoutPriceRows(adapter, priceIds) : null;
};

export const computeCheckoutAlternateCurrencies = async (
	adapter: DBAdapter | DBTransactionAdapter,
	session: DbCheckoutSession,
	lineItems: readonly DbCheckoutSessionLineItem[],
	loaded: CheckoutPriceRows | null = null,
): Promise<Currency[]> => {
	if (!offersAlternateCurrencies(session, lineItems)) return [];
	const { findOne } = getAdapterOperations(adapter);
	const uniquePriceIds = [...new Set(lineItems.map((item) => item.price_id))];
	const rows = loaded ?? (await loadCheckoutPriceRows(adapter, uniquePriceIds));
	const wanted = new Set(uniquePriceIds);
	const priceRows = rows.prices.filter((price) => wanted.has(price.id));
	const pricesById = new Map(priceRows.map((price) => [price.id, price]));
	if (pricesById.size !== uniquePriceIds.length) return [];

	const { options: priceOptions, tiers, tierOptions } = rows;
	const tierPriceById = new Map(tiers.map((tier) => [tier.id, tier.price_id]));
	const currenciesByPrice = new Map<string, Set<string>>();
	for (const price of priceRows) {
		currenciesByPrice.set(price.id, new Set([price.currency]));
	}
	for (const option of priceOptions) {
		currenciesByPrice.get(option.price_id)?.add(option.currency);
	}
	for (const tierOption of tierOptions) {
		const priceId = tierPriceById.get(tierOption.price_tier_id);
		if (priceId) currenciesByPrice.get(priceId)?.add(tierOption.currency);
	}
	const priceInputs = new Map(
		priceRows.map((price) => [
			price.id,
			priceFromRows(price, {
				options: priceOptions.filter((option) => option.price_id === price.id),
				tiers: tiers.filter((tier) => tier.price_id === price.id),
				tierOptions: tierOptions.filter(
					(option) => tierPriceById.get(option.price_tier_id) === price.id,
				),
			}),
		]),
	);

	let intersection: Set<string> | null = null;
	for (const priceId of uniquePriceIds) {
		const supported = currenciesByPrice.get(priceId) ?? new Set<string>();
		if (intersection === null) {
			intersection = new Set(supported);
		} else {
			for (const currency of Array.from(intersection)) {
				if (!supported.has(currency)) {
					intersection.delete(currency);
				}
			}
		}
	}
	if (!intersection || intersection.size === 0) return [];

	const candidates: Currency[] = [];
	for (const candidate of intersection) {
		if (candidate === session.currency) continue;
		const parsed = publishedCurrencySchema.safeParse(candidate);
		if (parsed.success) candidates.push(parsed.data);
	}
	candidates.sort((left, right) => left.localeCompare(right));
	if (candidates.length === 0) return [];

	const discountRefs = sessionDiscountRefs(session);
	const appliedDiscounts: Array<{
		stored: DbDiscount;
		eligible: readonly boolean[];
	}> = [];
	if (discountRefs.length > 0) {
		const items = lineItems.map((item) => {
			const price = pricesById.get(item.price_id)!;
			return {
				price_id: addPrefix("prices", price.id),
				product_id: price.product_id,
			};
		});
		for (const ref of discountRefs) {
			const stored = await findOne("discounts", [
				{ field: "id", value: stripPrefix(ref.discount_id) },
			]);
			if (!stored) continue;
			const applicability = await resolveDiscountApplicability(adapter, {
				discount_id: ref.discount_id,
				customer_id: addPrefix("customers", session.customer_id),
				items,
				include_deleted: true,
			});
			appliedDiscounts.push({ stored, eligible: applicability.eligible });
		}
	}

	const alternate: Currency[] = [];
	for (const candidate of candidates) {
		const lineAmounts: number[] = [];
		let allLinesPriced = true;
		for (const item of lineItems) {
			const price = pricesById.get(item.price_id)!;
			const amount = lineAmountInCurrency(
				price,
				priceInputs.get(price.id)!,
				item.quantity,
				parseCurrency(candidate),
			);
			if (amount === null) {
				allLinesPriced = false;
				break;
			}
			lineAmounts.push(amount);
		}
		if (!allLinesPriced) continue;

		let allDiscountsValid = true;
		for (const { stored, eligible } of appliedDiscounts) {
			let resolved;
			try {
				resolved = await requireDiscountAmountsIn(adapter, stored, candidate);
			} catch (error) {
				if (
					error instanceof ApiError &&
					error.errorCode === "CURRENCY_MISMATCH"
				) {
					allDiscountsValid = false;
					break;
				}
				throw error;
			}
			const eligibleBase = lineAmounts.reduce(
				(sum, amount, index) =>
					eligible[index] && amount > 0 ? exactInteger(sum + amount) : sum,
				0,
			);
			if (eligibleBase < resolved.minimum_amount) {
				allDiscountsValid = false;
				break;
			}
		}
		if (!allDiscountsValid) continue;

		alternate.push(candidate);
	}

	return alternate;
};
