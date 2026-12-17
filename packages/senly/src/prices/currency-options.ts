import { ApiError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type {
	DbPrice,
	DbPriceCurrencyOption,
	DbPriceTier,
	DbPriceTierCurrencyOption,
} from "@/core/types/db/schema/db";

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

export type PriceCurrencyOptionLike = {
	currency: string;
	unit_amount: number | null;
	billing_threshold_amount_gte: number | null;
};

export type PriceTierCurrencyOptionLike = {
	price_tier_id?: number;
	currency: string;
	unit_amount: number;
	flat_amount: number;
};

export type PriceTierWithOptions = {
	id: number;
	up_to: number | null;
	unit_amount: number;
	flat_amount: number;
	currency: string;
	currency_options?: readonly PriceTierCurrencyOptionLike[] | undefined;
};

export type PriceWithCurrencyOptions = {
	model: string;
	currency: string;
	unit_amount: number;
	billing_threshold_amount_gte: number | null;
	currency_options?: readonly PriceCurrencyOptionLike[] | undefined;
	tiers?: readonly PriceTierWithOptions[] | undefined;
	tier_currency_options?:
		| readonly (PriceTierCurrencyOptionLike & {
				price_tier_id: number;
		  })[]
		| undefined;
};

const toPriceOption = (
	row: DbPriceCurrencyOption,
): PriceCurrencyOptionLike => ({
	currency: String(row.currency),
	unit_amount: row.unit_amount === null ? null : Number(row.unit_amount),
	billing_threshold_amount_gte:
		row.billing_threshold_amount_gte === null
			? null
			: Number(row.billing_threshold_amount_gte),
});

const toPriceTier = (row: DbPriceTier): PriceTierWithOptions => ({
	id: Number(row.id),
	up_to: row.up_to === null ? null : Number(row.up_to),
	unit_amount: Number(row.unit_amount),
	flat_amount: Number(row.flat_amount),
	currency: String(row.currency),
});

const toPriceTierOption = (
	row: DbPriceTierCurrencyOption,
): PriceTierCurrencyOptionLike & { price_tier_id: number } => ({
	price_tier_id: Number(row.price_tier_id),
	currency: String(row.currency),
	unit_amount: Number(row.unit_amount),
	flat_amount: Number(row.flat_amount),
});

const toPriceInput = (row: DbPrice): PriceWithCurrencyOptions => ({
	model: String(row.model),
	currency: String(row.currency),
	unit_amount: Number(row.unit_amount),
	billing_threshold_amount_gte:
		row.billing_threshold_amount_gte === null
			? null
			: Number(row.billing_threshold_amount_gte),
});

export const priceFromRows = (
	price: DbPrice,
	rows: {
		options: readonly DbPriceCurrencyOption[];
		tiers: readonly DbPriceTier[];
		tierOptions: readonly DbPriceTierCurrencyOption[];
	},
): PriceWithCurrencyOptions => ({
	...toPriceInput(price),
	currency_options: rows.options.map(toPriceOption),
	tiers: rows.tiers.map(toPriceTier),
	tier_currency_options: rows.tierOptions.map(toPriceTierOption),
});

const withTransaction = async <T>(
	adapter: DBAdapter | DBTransactionAdapter,
	fn: () => Promise<T>,
): Promise<T> =>
	"transaction" in adapter ? await runWithTransaction(adapter, fn) : await fn();

export type ResolvedPriceTierAmount = {
	id: number;
	up_to: number | null;
	unit_amount: number;
	flat_amount: number;
	currency: string;
};

export type ResolvedPriceAmount =
	| {
			kind: "unit";
			currency: string;
			unit_amount: number;
			billing_threshold_amount_gte: number | null;
	  }
	| {
			kind: "tiered";
			currency: string;
			tiers: ResolvedPriceTierAmount[];
			billing_threshold_amount_gte: number | null;
	  };

const isTieredModel = (model: string): boolean =>
	model === "TIERED" || model === "VOLUME";

const compareTiers = (
	left: Pick<PriceTierWithOptions, "id" | "up_to">,
	right: Pick<PriceTierWithOptions, "id" | "up_to">,
): number => {
	if (left.up_to === null && right.up_to !== null) return 1;
	if (left.up_to !== null && right.up_to === null) return -1;
	if (
		left.up_to !== null &&
		right.up_to !== null &&
		left.up_to !== right.up_to
	) {
		return left.up_to - right.up_to;
	}
	return left.id - right.id;
};

const assertValidCurrency = (currency: string): void => {
	if (!CURRENCY_CODE_RE.test(currency)) {
		throw new ApiError(
			`Currency '${currency}' must be a 3-letter uppercase ISO code`,
			"VALIDATION_ERROR",
			400,
			{ param: "currency" },
		);
	}
};

export const priceAmountIn = (
	price: PriceWithCurrencyOptions,
	currency: string,
): ResolvedPriceAmount | null => {
	if (!CURRENCY_CODE_RE.test(currency)) return null;

	if (isTieredModel(price.model)) {
		const tiers = [...(price.tiers ?? [])].sort(compareTiers);
		if (tiers.length === 0) return null;

		if (price.currency === currency) {
			if (tiers.some((tier) => tier.currency !== currency)) return null;
			return {
				kind: "tiered",
				currency,
				tiers: tiers.map((tier) => ({
					id: tier.id,
					up_to: tier.up_to,
					unit_amount: tier.unit_amount,
					flat_amount: tier.flat_amount,
					currency,
				})),
				billing_threshold_amount_gte:
					price.billing_threshold_amount_gte ?? null,
			};
		}

		const resolvedTiers: ResolvedPriceTierAmount[] = [];
		for (const tier of tiers) {
			const option =
				tier.currency_options?.find((entry) => entry.currency === currency) ??
				price.tier_currency_options?.find(
					(entry) =>
						entry.price_tier_id === tier.id && entry.currency === currency,
				);
			if (!option) return null;
			resolvedTiers.push({
				id: tier.id,
				up_to: tier.up_to,
				unit_amount: option.unit_amount,
				flat_amount: option.flat_amount,
				currency,
			});
		}

		const priceOption = price.currency_options?.find(
			(entry) => entry.currency === currency,
		);
		return {
			kind: "tiered",
			currency,
			tiers: resolvedTiers,
			billing_threshold_amount_gte:
				priceOption?.billing_threshold_amount_gte ?? null,
		};
	}

	if (price.currency === currency) {
		return {
			kind: "unit",
			currency,
			unit_amount: price.unit_amount,
			billing_threshold_amount_gte: price.billing_threshold_amount_gte ?? null,
		};
	}

	const option = price.currency_options?.find(
		(entry) => entry.currency === currency,
	);
	if (!option || option.unit_amount === null) return null;

	return {
		kind: "unit",
		currency,
		unit_amount: option.unit_amount,
		billing_threshold_amount_gte: option.billing_threshold_amount_gte ?? null,
	};
};

export const findPriceAmountIn = async (
	adapter: DBAdapter | DBTransactionAdapter,
	priceId: string,
	currency: string,
): Promise<ResolvedPriceAmount | null> => {
	if (!CURRENCY_CODE_RE.test(currency)) return null;
	const { findOne, findMany } = getAdapterOperations(adapter);
	const rawPriceId = stripPrefix(priceId);
	const price = await findOne("prices", [{ field: "id", value: rawPriceId }]);
	if (!price) return null;

	const basePrice = toPriceInput(price);
	if (!isTieredModel(basePrice.model)) {
		if (basePrice.currency === currency) {
			return priceAmountIn(basePrice, currency);
		}
		const option = await findOne("price_currency_options", [
			{ field: "price_id", value: price.id },
			{ field: "currency", value: currency },
		]);
		return priceAmountIn(
			{
				...basePrice,
				currency_options: option ? [toPriceOption(option)] : [],
			},
			currency,
		);
	}

	const tiers = (
		await findMany("price_tiers", [{ field: "price_id", value: price.id }])
	).map(toPriceTier);
	if (basePrice.currency === currency) {
		return priceAmountIn({ ...basePrice, tiers }, currency);
	}

	const tierIds = tiers.map((tier) => tier.id);
	const priceOption = await findOne("price_currency_options", [
		{ field: "price_id", value: price.id },
		{ field: "currency", value: currency },
	]);
	const tierOptions =
		tierIds.length > 0
			? await findMany("price_tier_currency_options", [
					{ field: "price_tier_id", operator: "in", value: tierIds },
					{ field: "currency", value: currency },
				])
			: [];

	return priceAmountIn(
		{
			...basePrice,
			currency_options: priceOption ? [toPriceOption(priceOption)] : [],
			tiers,
			tier_currency_options: tierOptions.map(toPriceTierOption),
		},
		currency,
	);
};

export const findPriceAmountsIn = async (
	adapter: DBAdapter | DBTransactionAdapter,
	prices: readonly DbPrice[],
	currency: string,
): Promise<Map<string, ResolvedPriceAmount | null>> => {
	const amounts = new Map<string, ResolvedPriceAmount | null>();
	if (!CURRENCY_CODE_RE.test(currency)) return amounts;
	const { findMany } = getAdapterOperations(adapter);
	const foreignIds = prices.flatMap((price) =>
		price.currency === currency ? [] : [price.id],
	);
	const tieredIds = prices.flatMap((price) =>
		isTieredModel(String(price.model)) ? [price.id] : [],
	);
	const options =
		foreignIds.length > 0
			? await findMany(
					"price_currency_options",
					[
						{ field: "price_id", value: foreignIds, operator: "in" },
						{ field: "currency", value: currency },
					],
					{ limit: foreignIds.length },
				)
			: [];
	const tiers =
		tieredIds.length > 0
			? await findMany("price_tiers", [
					{ field: "price_id", value: tieredIds, operator: "in" },
				])
			: [];
	const foreign = new Set(foreignIds);
	const foreignTierIds = tiers.flatMap((tier) =>
		foreign.has(tier.price_id) ? [tier.id] : [],
	);
	const tierOptions =
		foreignTierIds.length > 0
			? await findMany("price_tier_currency_options", [
					{ field: "price_tier_id", operator: "in", value: foreignTierIds },
					{ field: "currency", value: currency },
				])
			: [];
	const tierPriceIds = new Map(tiers.map((tier) => [tier.id, tier.price_id]));
	for (const price of prices) {
		amounts.set(
			price.id,
			priceAmountIn(
				priceFromRows(price, {
					options: options.filter((option) => option.price_id === price.id),
					tiers: tiers.filter((tier) => tier.price_id === price.id),
					tierOptions: tierOptions.filter(
						(option) => tierPriceIds.get(option.price_tier_id) === price.id,
					),
				}),
				currency,
			),
		);
	}
	return amounts;
};

export const setPriceCurrencyOption = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		price_id: string;
		currency: string;
		unit_amount?: number | null;
		billing_threshold_amount_gte?: number | null;
	},
): Promise<DbPriceCurrencyOption> => {
	assertValidCurrency(input.currency);
	if (
		input.unit_amount !== undefined &&
		input.unit_amount !== null &&
		(!Number.isSafeInteger(input.unit_amount) || input.unit_amount < 0)
	) {
		throw new ApiError(
			"unit_amount must be a non-negative integer",
			"VALIDATION_ERROR",
			400,
			{ param: "unit_amount" },
		);
	}
	if (
		input.billing_threshold_amount_gte !== undefined &&
		input.billing_threshold_amount_gte !== null &&
		(!Number.isSafeInteger(input.billing_threshold_amount_gte) ||
			input.billing_threshold_amount_gte <= 0)
	) {
		throw new ApiError(
			"billing_threshold_amount_gte must be a positive integer",
			"VALIDATION_ERROR",
			400,
			{ param: "billing_threshold_amount_gte" },
		);
	}

	return withTransaction(adapter, async () => {
		const { findMany, create, update } = getAdapterOperations(adapter);
		const rawPriceId = stripPrefix(input.price_id);
		const [price] = await findMany(
			"prices",
			[{ field: "id", value: rawPriceId }],
			{ limit: 1, lock: "update" },
		);
		if (!price) {
			throw new ApiError(
				`Price '${addPrefix("prices", rawPriceId)}' not found`,
				"PRICE_NOT_FOUND",
				404,
			);
		}
		if (price.currency === input.currency) {
			throw new ApiError(
				`Price '${addPrefix("prices", price.id)}' already uses '${input.currency}' as its own currency`,
				"VALIDATION_ERROR",
				400,
				{ param: "currency" },
			);
		}
		if (isTieredModel(price.model)) {
			if (input.unit_amount !== undefined && input.unit_amount !== null) {
				throw new ApiError(
					"unit_amount is not allowed in currency_options for TIERED/VOLUME prices",
					"VALIDATION_ERROR",
					400,
					{ param: "currency_options" },
				);
			}
		} else if (input.unit_amount === undefined || input.unit_amount === null) {
			throw new ApiError(
				"currency_options must provide unit_amount for non-tiered prices",
				"VALIDATION_ERROR",
				400,
				{ param: "currency_options" },
			);
		}
		if (
			input.billing_threshold_amount_gte !== undefined &&
			input.billing_threshold_amount_gte !== null &&
			price.type !== "METERED"
		) {
			throw new ApiError(
				"currency_options billing_thresholds is allowed only for METERED prices",
				"VALIDATION_ERROR",
				400,
				{ param: "currency_options" },
			);
		}
		const [existing] = await findMany(
			"price_currency_options",
			[
				{ field: "price_id", value: price.id },
				{ field: "currency", value: input.currency },
			],
			{ limit: 1, lock: "update" },
		);
		const at = realClock.now();
		if (existing) {
			if (existing.unit_amount !== (input.unit_amount ?? null)) {
				throw new ApiError(
					`Price '${addPrefix("prices", price.id)}' already charges ${existing.unit_amount ?? "tiered amounts"} in '${input.currency}'; create a new price to charge a different amount`,
					"PRICE_AMOUNT_IMMUTABLE",
					409,
					{ param: `currency_options.${input.currency}.unit_amount` },
				);
			}
			const updated = await update(
				"price_currency_options",
				[{ field: "id", value: existing.id }],
				{
					billing_threshold_amount_gte:
						input.billing_threshold_amount_gte ?? null,
					updated_at: at,
				},
			);
			return updated ?? existing;
		}
		return create("price_currency_options", {
			price_id: price.id,
			currency: input.currency,
			unit_amount: input.unit_amount ?? null,
			billing_threshold_amount_gte: input.billing_threshold_amount_gte ?? null,
			created_at: at,
			updated_at: at,
		});
	});
};

export const setPriceTierCurrencyOption = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		price_tier_id: number;
		currency: string;
		unit_amount: number;
		flat_amount?: number;
	},
): Promise<DbPriceTierCurrencyOption> => {
	assertValidCurrency(input.currency);
	if (!Number.isSafeInteger(input.unit_amount) || input.unit_amount < 0) {
		throw new ApiError(
			"unit_amount must be a non-negative integer",
			"VALIDATION_ERROR",
			400,
			{ param: "unit_amount" },
		);
	}
	const flatAmount = input.flat_amount ?? 0;
	if (!Number.isSafeInteger(flatAmount) || flatAmount < 0) {
		throw new ApiError(
			"flat_amount must be a non-negative integer",
			"VALIDATION_ERROR",
			400,
			{ param: "flat_amount" },
		);
	}

	return withTransaction(adapter, async () => {
		const { findMany, create, update } = getAdapterOperations(adapter);
		const [tier] = await findMany(
			"price_tiers",
			[{ field: "id", value: input.price_tier_id }],
			{ limit: 1, lock: "update" },
		);
		if (!tier) {
			throw new ApiError(
				`Price tier '${input.price_tier_id}' not found`,
				"PRICE_NOT_FOUND",
				404,
			);
		}
		if (tier.currency === input.currency) {
			throw new ApiError(
				`Price tier '${tier.id}' already uses '${input.currency}' as its own currency`,
				"VALIDATION_ERROR",
				400,
				{ param: "currency" },
			);
		}
		const [existing] = await findMany(
			"price_tier_currency_options",
			[
				{ field: "price_tier_id", value: tier.id },
				{ field: "currency", value: input.currency },
			],
			{ limit: 1, lock: "update" },
		);
		const at = realClock.now();
		if (existing) {
			const updated = await update(
				"price_tier_currency_options",
				[{ field: "id", value: existing.id }],
				{
					unit_amount: input.unit_amount,
					flat_amount: flatAmount,
					updated_at: at,
				},
			);
			return updated ?? existing;
		}
		return create("price_tier_currency_options", {
			price_tier_id: tier.id,
			currency: input.currency,
			unit_amount: input.unit_amount,
			flat_amount: flatAmount,
			created_at: at,
			updated_at: at,
		});
	});
};
