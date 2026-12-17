import { ApiError, type CursorParam, InvalidCursorError } from "@senly/errors";
import type {
	BillingInterval,
	Currency,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { Model, TaxBehavior } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	formatPriceCurrencyOptions,
	formatPriceTierCurrencyOptions,
	priceResponse,
	priceTierResponse,
	productResponse,
} from "@/core/db/adapters/internal/responses/catalog";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { availablePriceWhere } from "@/core/prices/availability";
import {
	setPriceCurrencyOption,
	setPriceTierCurrencyOption,
} from "@/core/prices/currency-options";
import type {
	PriceCreateRequest,
	PriceDeleteResponse,
	PriceListResponse,
	PriceResponse,
	PriceTierCreateRequest,
	PriceTierListResponse,
	PriceTierResponse,
	PriceUpdateRequest,
	ProductCreateRequest,
	ProductDeleteResponse,
	ProductListResponse,
	ProductResponse,
	ProductUpdateRequest,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbPriceInsert, DbProduct } from "@/core/types/db/schema/db";
import { productTaxColumns } from "@/core/utils/basis-points";

import { type ListOrder, matchAny } from "./pagination";

type ProductsMethodKeys =
	| "createProduct"
	| "findProductById"
	| "findProductByName"
	| "updateProduct"
	| "deleteProduct"
	| "listProducts"
	| "findActiveProducts"
	| "createPrice"
	| "findPriceById"
	| "updatePrice"
	| "archivePrice"
	| "listPrices"
	| "findPricesByProduct"
	| "findActivePricesByProduct"
	| "findProductsByIds"
	| "findPricesByIds"
	| "createPriceTiers"
	| "findPriceTiersByPrice"
	| "listPriceTiers"
	| "deletePriceTiersByPrice"
	| "lockPriceTiersForChange"
	| "replacePriceTiers";

export const createProductsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, ProductsMethodKeys> => {
	const {
		adapter,
		billingThresholds,
		create,
		cursorPage,
		findLiveSubscriptionWithItems,
		findMany,
		findOne,
		findSubscriptionBillingEndedItems,
		removeMany,
		update,
		updateMany,
		validatePriceUsage,
	} = ctx;

	const loadPriceOptionsById = async (
		priceIds: readonly string[],
	): Promise<Map<string, PriceResponse["currency_options"]>> => {
		const unique = [...new Set(priceIds)];
		if (unique.length === 0) return new Map();
		const rows = await findMany("price_currency_options", [
			{ field: "price_id", operator: "in", value: unique },
		]);
		const grouped = new Map<string, typeof rows>();
		for (const row of rows) {
			const list = grouped.get(row.price_id) ?? [];
			list.push(row);
			grouped.set(row.price_id, list);
		}
		return new Map(
			[...grouped.entries()].map(([id, list]) => [
				id,
				formatPriceCurrencyOptions(list),
			]),
		);
	};

	const hydratePrice = async (
		row: Awaited<ReturnType<typeof findOne<"prices">>>,
	): Promise<PriceResponse | null> => {
		if (!row) return null;
		const options = await loadPriceOptionsById([row.id]);
		return priceResponse(row, options.get(row.id) ?? {});
	};

	const hydratePrices = async (
		rows: Awaited<ReturnType<typeof findMany<"prices">>>,
	): Promise<PriceResponse[]> => {
		const options = await loadPriceOptionsById(rows.map((row) => row.id));
		return rows.map((row) => priceResponse(row, options.get(row.id) ?? {}));
	};

	const hasOptionBillingThreshold = (
		currencyOptions: PriceCreateRequest["currency_options"],
	): boolean =>
		currencyOptions !== undefined &&
		Object.values(currencyOptions).some(
			(option) =>
				option?.billing_thresholds !== undefined &&
				option.billing_thresholds !== null,
		);

	const writePriceCurrencyOptions = async (
		priceId: string,
		currencyOptions: PriceCreateRequest["currency_options"],
	): Promise<PriceResponse["currency_options"]> => {
		if (!currencyOptions) return {};
		for (const [currency, option] of Object.entries(currencyOptions)) {
			if (!option) continue;
			await setPriceCurrencyOption(adapter, {
				price_id: priceId,
				currency,
				unit_amount: option.unit_amount ?? null,
				billing_threshold_amount_gte:
					option.billing_thresholds?.amount_gte ?? null,
			});
		}
		const loaded = await loadPriceOptionsById([priceId]);
		return loaded.get(priceId) ?? {};
	};

	const loadTierOptionsById = async (
		tierIds: readonly number[],
	): Promise<Map<number, PriceTierResponse["currency_options"]>> => {
		const unique = [...new Set(tierIds)];
		if (unique.length === 0) return new Map();
		const rows = await findMany("price_tier_currency_options", [
			{ field: "price_tier_id", operator: "in", value: unique },
		]);
		const grouped = new Map<number, typeof rows>();
		for (const row of rows) {
			const list = grouped.get(row.price_tier_id) ?? [];
			list.push(row);
			grouped.set(row.price_tier_id, list);
		}
		return new Map(
			[...grouped.entries()].map(([id, list]) => [
				id,
				formatPriceTierCurrencyOptions(list),
			]),
		);
	};

	const hydrateTiers = async (
		rows: Awaited<ReturnType<typeof findMany<"price_tiers">>>,
	): Promise<PriceTierResponse[]> => {
		const options = await loadTierOptionsById(rows.map((row) => row.id));
		return rows.map((row) => priceTierResponse(row, options.get(row.id) ?? {}));
	};

	const writeTierCurrencyOptions = async (
		tierId: number,
		currencyOptions: PriceTierCreateRequest["currency_options"],
	): Promise<PriceTierResponse["currency_options"]> => {
		if (!currencyOptions) return {};
		for (const [currency, option] of Object.entries(currencyOptions)) {
			if (!option) continue;
			await setPriceTierCurrencyOption(adapter, {
				price_tier_id: tierId,
				currency,
				unit_amount: option.unit_amount,
				flat_amount: option.flat_amount ?? 0,
			});
		}
		const loaded = await loadTierOptionsById([tierId]);
		return loaded.get(tierId) ?? {};
	};

	return {
		createProduct: async (
			product: ProductCreateRequest,
		): Promise<ProductResponse> => {
			return runWithTransaction(adapter, async () => {
				const productTimestamps = createTimestampPair();
				const createProduct = await create("products", {
					name: product.name,
					description: product.description ?? null,
					// SAFETY: product creation schema validates type against Product enum.
					type: product.type as Product,
					images: product.images ?? [],
					active: product.active,
					metadata: product.metadata ?? {},
					dunning: product.dunning ?? null,
					marketing_features: product.marketing_features ?? [],
					package_dimensions: product.package_dimensions ?? null,
					shippable: product.shippable ?? false,
					...productTaxColumns(product.tax ?? 0),
					url: product.url ?? null,
					...productTimestamps,
				});

				let defaultPrice: PriceResponse | null = null;
				if (product.default_price_data) {
					const priceTimestamps = createTimestampPair();
					await validatePriceUsage(
						product.default_price_data.type,
						product.default_price_data.meter_id,
						product.default_price_data.usage_aggregation,
						"default_price_data.usage_aggregation",
					);
					if (
						product.default_price_data.billing_thresholds ||
						hasOptionBillingThreshold(
							product.default_price_data.currency_options,
						)
					) {
						await billingThresholds.refuseUnsupportedPrice(
							{
								type: product.default_price_data.type,
								model: product.default_price_data.pricing_model,
								meter_id: product.default_price_data.meter_id ?? null,
							},
							"default_price_data",
						);
					}
					const createdPrice = await create("prices", {
						product_id: createProduct.id,
						meter_id: product.default_price_data.meter_id ?? null,
						unit_amount: product.default_price_data.unit_amount,
						// SAFETY: default_price_data schema validates currency against published Currency values.
						currency: product.default_price_data.currency as Currency,
						// SAFETY: default_price_data schema validates type against Price enum.
						type: product.default_price_data.type as Price,
						// SAFETY: default_price_data schema validates pricing_model against Model enum.
						model: product.default_price_data.pricing_model as Model,
						// SAFETY: default_price_data schema validates billing_interval against BillingInterval enum.
						billing_interval: product.default_price_data
							.billing_interval as BillingInterval,
						billing_interval_count:
							product.default_price_data.billing_interval_count ?? undefined,
						trial_period_days:
							product.default_price_data.trial_period_days ?? null,
						// SAFETY: default_price_data schema validates usage_aggregation against UsageAggregation enum.
						usage_aggregation: product.default_price_data
							.usage_aggregation as UsageAggregation,
						transform_quantity_divide_by:
							product.default_price_data.transform_quantity?.divide_by ?? null,
						transform_quantity_round:
							product.default_price_data.transform_quantity?.round ?? null,
						billing_threshold_amount_gte:
							product.default_price_data.billing_thresholds?.amount_gte ?? null,
						tax_behavior:
							product.default_price_data.tax_behavior ?? TaxBehavior.EXCLUSIVE,
						active: true,
						metadata: product.default_price_data.metadata ?? {},
						...priceTimestamps,
					});

					const createdOptions = await writePriceCurrencyOptions(
						createdPrice.id,
						product.default_price_data.currency_options,
					);
					defaultPrice = priceResponse(createdPrice, createdOptions);
					await update("products", [{ field: "id", value: createProduct.id }], {
						default_price_id: createdPrice.id,
					});
				}
				return productResponse(createProduct, defaultPrice);
			});
		},

		findProductById: async (productId) => {
			const response = await findOne("products", [
				{ field: "id", value: productId },
				{ field: "deleted", value: false },
			]);

			if (!response) {
				return null;
			}

			const price = response.default_price_id
				? await findOne("prices", [
						{ field: "id", value: response.default_price_id },
					])
				: null;
			if (!price) {
				return productResponse(response, null);
			}

			const defaultPrice = await hydratePrice(price);

			return productResponse(response, defaultPrice);
		},

		findProductByName: async (
			name: string,
		): Promise<ProductResponse | null> => {
			const response = await findOne("products", [
				{ field: "normalized_name", value: name.trim().toLowerCase() },
				{ field: "deleted", value: false },
			]);

			if (!response) {
				return null;
			}

			const price = response.default_price_id
				? await findOne("prices", [
						{ field: "id", value: response.default_price_id },
					])
				: null;

			return productResponse(response, await hydratePrice(price));
		},

		updateProduct: async (
			productId: string,
			data: ProductUpdateRequest,
		): Promise<ProductResponse> => {
			return runWithTransaction(adapter, async () => {
				const existingProduct = await findOne("products", [
					{ field: "id", value: productId },
					{ field: "deleted", value: false },
				]);

				if (!existingProduct) {
					throw new Error("Product not found");
				}

				const patch: Partial<DbProduct> = {};
				if (data.name !== undefined) patch.name = data.name;
				if (data.description !== undefined)
					patch.description = data.description;
				if (data.type !== undefined) {
					// SAFETY: product update schema validates type against Product enum.
					patch.type = data.type as Product;
				}
				if (data.images !== undefined) patch.images = data.images;
				if (data.active !== undefined) patch.active = data.active;
				if (data.metadata !== undefined) patch.metadata = data.metadata;
				if (data.dunning !== undefined) patch.dunning = data.dunning;
				if (data.marketing_features !== undefined)
					patch.marketing_features = data.marketing_features;
				if (data.package_dimensions !== undefined)
					patch.package_dimensions = data.package_dimensions;
				if (data.shippable !== undefined)
					patch.shippable = data.shippable ?? false;
				if (data.url !== undefined) patch.url = data.url;

				if (data.default_price) {
					const priceId = stripPrefix(data.default_price);
					const price = await findOne("prices", [
						{ field: "id", value: priceId },
						{ field: "product_id", value: productId },
						{ field: "archived_at", value: null },
					]);
					if (!price) throw new Error("Price not found for this product");
					patch.default_price_id = priceId;
				}

				if (data.default_price_data) {
					const priceTimestamps = createTimestampPair();
					await validatePriceUsage(
						data.default_price_data.type,
						data.default_price_data.meter_id,
						data.default_price_data.usage_aggregation,
						"default_price_data.usage_aggregation",
					);
					if (
						data.default_price_data.billing_thresholds ||
						hasOptionBillingThreshold(data.default_price_data.currency_options)
					) {
						await billingThresholds.refuseUnsupportedPrice(
							{
								type: data.default_price_data.type,
								model: data.default_price_data.pricing_model,
								meter_id: data.default_price_data.meter_id ?? null,
							},
							"default_price_data",
						);
					}
					const createdPrice = await create("prices", {
						product_id: productId,
						meter_id: data.default_price_data.meter_id ?? null,
						unit_amount: data.default_price_data.unit_amount,
						// SAFETY: default_price_data schema validates currency against published Currency values.
						currency: data.default_price_data.currency as Currency,
						// SAFETY: default_price_data schema validates type against Price enum.
						type: data.default_price_data.type as Price,
						// SAFETY: default_price_data schema validates pricing_model against Model enum.
						model: data.default_price_data.pricing_model as Model,
						// SAFETY: default_price_data schema validates billing_interval against BillingInterval enum.
						billing_interval: data.default_price_data
							.billing_interval as BillingInterval,
						billing_interval_count:
							data.default_price_data.billing_interval_count ?? undefined,
						trial_period_days:
							data.default_price_data.trial_period_days ?? null,
						// SAFETY: default_price_data schema validates usage_aggregation against UsageAggregation enum.
						usage_aggregation: data.default_price_data
							.usage_aggregation as UsageAggregation,
						transform_quantity_divide_by:
							data.default_price_data.transform_quantity?.divide_by ?? null,
						transform_quantity_round:
							data.default_price_data.transform_quantity?.round ?? null,
						billing_threshold_amount_gte:
							data.default_price_data.billing_thresholds?.amount_gte ?? null,
						tax_behavior:
							data.default_price_data.tax_behavior ?? TaxBehavior.EXCLUSIVE,
						active: true,
						metadata: data.default_price_data.metadata ?? {},
						...priceTimestamps,
					});

					await writePriceCurrencyOptions(
						createdPrice.id,
						data.default_price_data.currency_options,
					);
					patch.default_price_id = createdPrice.id;
				}

				const updated = await update(
					"products",
					[{ field: "id", value: productId }],
					patch,
				);

				if (!updated) throw new Error("Product not found");

				let defaultPrice: PriceResponse | null = null;
				if (updated.default_price_id) {
					const price = await findOne("prices", [
						{ field: "id", value: updated.default_price_id },
					]);
					if (price) defaultPrice = await hydratePrice(price);
				}

				return productResponse(updated, defaultPrice);
			});
		},

		deleteProduct: async (
			productId: string,
		): Promise<ProductDeleteResponse> => {
			return runWithTransaction(adapter, async () => {
				await update("products", [{ field: "id", value: productId }], {
					deleted: true,
					deleted_at: realClock.now(),
				});
				await updateMany(
					"prices",
					[{ field: "product_id", value: productId }],
					{ active: false },
				);

				return {
					id: addPrefix("products", productId),
					object: "product" as const,
					deleted: true as const,
				};
			});
		},

		listProducts: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: { active?: boolean },
			order?: ListOrder,
		): Promise<AdapterList<ProductListResponse>> => {
			if (starting_after && ending_before) {
				throw new Error(
					"Cannot use both starting_after and ending_before. They are mutually exclusive, please either use `starting_after` or `ending_before`",
				);
			}
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.active !== undefined)
				filters.push({ field: "active", value: where.active });
			const { rows: data, hasMore } = await cursorPage("products", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
				order,
			});

			const priceIds = data
				.map((p) => p.default_price_id)
				.filter((id): id is string => id !== null);

			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				: [];

			const priceOptions = await loadPriceOptionsById(
				prices.map((price) => price.id),
			);
			const priceMap = new Map(
				prices.map((p) => [
					p.id,
					priceResponse(p, priceOptions.get(p.id) ?? {}),
				]),
			);

			return {
				object: "list",
				data: data.map((p) =>
					productResponse(
						p,
						p.default_price_id
							? (priceMap.get(p.default_price_id) ?? null)
							: null,
					),
				),
				has_more: hasMore,
			};
		},

		findActiveProducts: async (): Promise<ProductResponse[]> => {
			const products = await findMany("products", [
				{ field: "deleted", value: false },
				{ field: "active", value: true },
			]);

			if (products.length === 0) return [];

			const priceIds = products
				.map((p) => p.default_price_id)
				.filter((id): id is string => id !== null);

			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				: [];

			const priceOptions = await loadPriceOptionsById(
				prices.map((price) => price.id),
			);
			const priceMap = new Map(
				prices.map((p) => [
					p.id,
					priceResponse(p, priceOptions.get(p.id) ?? {}),
				]),
			);

			return products.map((p) =>
				productResponse(
					p,
					p.default_price_id
						? (priceMap.get(p.default_price_id) ?? null)
						: null,
				),
			);
		},

		createPrice: async (price) =>
			runWithTransaction(adapter, async () => {
				const timestamps = createTimestampPair();
				await validatePriceUsage(
					price.type,
					price.meter_id,
					price.usage_aggregation,
				);
				if (
					price.billing_thresholds ||
					hasOptionBillingThreshold(price.currency_options)
				) {
					await billingThresholds.refuseUnsupportedPrice(
						{
							type: price.type,
							model: price.pricing_model ?? null,
							meter_id: price.meter_id ?? null,
						},
						"this price",
					);
				}
				const response = await create("prices", {
					product_id: price.product_id,
					meter_id: price.meter_id ?? null,
					currency: price.currency,
					type: price.type,
					model: price.pricing_model ?? undefined,
					active: price.active,
					unit_amount: price.unit_amount ?? 0,
					billing_interval: price.billing_interval ?? undefined,
					billing_interval_count: price.billing_interval_count ?? undefined,
					trial_period_days: price.trial_period_days ?? null,
					usage_aggregation: price.usage_aggregation ?? undefined,
					transform_quantity_divide_by:
						price.transform_quantity?.divide_by ?? null,
					transform_quantity_round: price.transform_quantity?.round ?? null,
					billing_threshold_amount_gte:
						price.billing_thresholds?.amount_gte ?? null,
					tax_behavior: price.tax_behavior,
					metadata: price.metadata ?? {},
					...timestamps,
				});

				const currencyOptions = await writePriceCurrencyOptions(
					response.id,
					price.currency_options,
				);

				return priceResponse(response, currencyOptions);
			}),

		findPriceById: async (
			priceId: string,
			options?: { includeArchived?: boolean },
		): Promise<PriceResponse | null> => {
			const filters: Where[] = [{ field: "id", value: priceId }];

			if (!options?.includeArchived) {
				filters.push({ field: "archived_at", value: null });
			}

			const response = await findOne("prices", filters);

			if (!response) {
				return null;
			}

			return hydratePrice(response);
		},

		updatePrice: async (
			priceId: string,
			data: PriceUpdateRequest,
		): Promise<PriceResponse> =>
			runWithTransaction(adapter, async () => {
				const patch: Partial<DbPriceInsert> = {};

				if (data.active !== undefined) patch.active = data.active;
				if (data.metadata !== undefined) patch.metadata = data.metadata;

				const updated =
					Object.keys(patch).length > 0
						? await update("prices", [{ field: "id", value: priceId }], patch)
						: await findOne("prices", [{ field: "id", value: priceId }]);

				if (!updated) {
					throw new Error("Price not found");
				}

				if (data.currency_options) {
					if (hasOptionBillingThreshold(data.currency_options)) {
						await billingThresholds.refuseUnsupportedPrice(
							{
								type: updated.type,
								model: updated.model ?? null,
								meter_id: updated.meter_id ?? null,
							},
							"this price",
						);
					}
					await writePriceCurrencyOptions(updated.id, data.currency_options);
				}

				const loadedOptions = await loadPriceOptionsById([updated.id]);
				return priceResponse(updated, loadedOptions.get(updated.id) ?? {});
			}),

		archivePrice: async (priceId: string): Promise<PriceDeleteResponse> => {
			return runWithTransaction(adapter, async () => {
				await update("prices", [{ field: "id", value: priceId }], {
					archived_at: realClock.now(),
					active: false,
				});
				await update(
					"products",
					[{ field: "default_price_id", value: priceId }],
					{
						default_price_id: null,
					},
				);
				return {
					id: addPrefix("prices", priceId),
					object: "price",
					deleted: true,
				};
			});
		},

		listPrices: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: {
				product_id?: string;
				active?: boolean;
				currency?: string;
				type?: string | readonly string[];
				pricing_model?: string | readonly string[];
			},
			order?: ListOrder,
		): Promise<AdapterList<PriceListResponse>> => {
			if (starting_after && ending_before) {
				throw new Error(
					"Cannot use both starting_after and ending_before. They are mutually exclusive, please either use `starting_after` or `ending_before`",
				);
			}
			const filters: Where[] = [{ field: "archived_at", value: null }];

			if (where?.product_id) {
				filters.push({ field: "product_id", value: where.product_id });
			}
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			if (where?.currency) {
				filters.push({ field: "currency", value: where.currency });
			}
			filters.push(
				...matchAny("type", where?.type),
				...matchAny("model", where?.pricing_model),
			);
			const { rows, hasMore } = await cursorPage("prices", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
				order,
			});

			return {
				object: "list",
				data: await hydratePrices(rows),
				has_more: hasMore,
			};
		},

		findPricesByProduct: async (
			productId: string,
		): Promise<PriceResponse[]> => {
			const prices = await findMany("prices", [
				{ field: "product_id", value: productId },
				{ field: "archived_at", value: null },
			]);

			return hydratePrices(prices);
		},

		findActivePricesByProduct: async (
			productId: string,
		): Promise<PriceResponse[]> => {
			const prices = await findMany("prices", [
				{ field: "product_id", value: productId },
				...availablePriceWhere,
			]);

			return hydratePrices(prices);
		},

		findProductsByIds: async (ids: string[]): Promise<ProductResponse[]> => {
			if (ids.length === 0) return [];

			const products = await findMany("products", [
				{ field: "id", operator: "in", value: ids },
				{ field: "deleted", value: false },
			]);

			const priceIds = products
				.map((product) => product.default_price_id)
				.filter((id): id is string => id !== null);
			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				: [];
			const priceOptions = await loadPriceOptionsById(
				prices.map((price) => price.id),
			);
			const priceMap = new Map(
				prices.map((price) => [
					price.id,
					priceResponse(price, priceOptions.get(price.id) ?? {}),
				]),
			);

			return products.map((product) =>
				productResponse(
					product,
					product.default_price_id
						? (priceMap.get(product.default_price_id) ?? null)
						: null,
				),
			);
		},

		findPricesByIds: async (ids: string[]): Promise<PriceResponse[]> => {
			if (ids.length === 0) return [];

			const prices = await findMany("prices", [
				{ field: "id", operator: "in", value: ids },
				{ field: "archived_at", value: null },
			]);

			return hydratePrices(prices);
		},

		createPriceTiers: async (
			priceId: string,
			tiers: PriceTierCreateRequest[],
		): Promise<PriceTierResponse[]> => {
			const price = await findOne("prices", [{ field: "id", value: priceId }]);

			if (!price) {
				throw new Error(`Price not found: ${priceId}`);
			}

			if (price.model !== Model.TIERED && price.model !== Model.VOLUME) {
				throw new Error(
					"Price tiers only allowed for TIERED or VOLUME pricing models",
				);
			}

			if (tiers.length === 0) {
				throw new Error("At least one tier is required");
			}

			const finiteTiers = tiers.filter(
				(t) => t.up_to !== null && t.up_to !== undefined,
			);
			const infiniteTiers = tiers.filter(
				(t) => t.up_to === null || t.up_to === undefined,
			);

			if (infiniteTiers.length !== 1) {
				throw new Error(
					"Exactly one tier must have up_to: null (the final tier)",
				);
			}

			const sortedFinite = [...finiteTiers].sort((a, b) => a.up_to! - b.up_to!);

			for (let i = 0; i < sortedFinite.length; i++) {
				if (sortedFinite[i]!.up_to! <= 0) {
					throw new Error("up_to must be positive");
				}
				if (i > 0 && sortedFinite[i]!.up_to === sortedFinite[i - 1]!.up_to) {
					throw new Error("Duplicate up_to values not allowed");
				}
			}

			const sortedTiers = [...sortedFinite, ...infiniteTiers];

			return runWithTransaction(adapter, async () => {
				const created: PriceTierResponse[] = [];

				for (const tier of sortedTiers) {
					const result = await create("price_tiers", {
						price_id: priceId,
						currency: price.currency,
						up_to: tier.up_to ?? null,
						unit_amount: tier.unit_amount,
						flat_amount: tier.flat_amount ?? 0,
					});

					const options = await writeTierCurrencyOptions(
						result.id,
						tier.currency_options,
					);
					created.push(priceTierResponse(result, options));
				}

				return created;
			});
		},

		findPriceTiersByPrice: async (
			priceId: string,
		): Promise<PriceTierListResponse> => {
			const data = await findMany(
				"price_tiers",
				[{ field: "price_id", value: priceId }],
				{
					sortBy: { field: "up_to", direction: "asc" },
				},
			);

			const sortedData = [...data].sort((a, b) => {
				if (a.up_to === null && b.up_to === null) return 0;
				if (a.up_to === null) return 1;
				if (b.up_to === null) return -1;
				return a.up_to - b.up_to;
			});

			return {
				object: "list" as const,
				data: await hydrateTiers(sortedData),
				price_id: priceId,
				has_more: false,
			};
		},

		listPriceTiers: async (priceId, limit, starting_after, ending_before) => {
			const pageSize = limit ?? 10;
			const tierCursor = async (
				param: CursorParam,
				tierId: number | undefined,
			) => {
				if (tierId === undefined) return null;
				const tier = await findOne("price_tiers", [
					{ field: "price_id", value: priceId },
					{ field: "id", value: tierId },
				]);
				if (!tier) throw new InvalidCursorError(param);
				return tier;
			};
			const after = await tierCursor("starting_after", starting_after);
			const before = await tierCursor("ending_before", ending_before);
			const finite: Where[] = [
				{ field: "price_id", value: priceId },
				{ field: "up_to", value: null, operator: "ne" },
			];

			if (before) {
				const rows = await findMany(
					"price_tiers",
					before.up_to === null
						? finite
						: [
								...finite,
								{ field: "up_to", value: before.up_to, operator: "lt" },
							],
					{
						limit: pageSize + 1,
						sortBy: { field: "up_to", direction: "desc" },
					},
				);
				return {
					object: "list" as const,
					data: await hydrateTiers(rows.slice(0, pageSize).reverse()),
					price_id: priceId,
					has_more: rows.length > pageSize,
				};
			}

			if (after?.up_to === null) {
				return {
					object: "list" as const,
					data: [],
					price_id: priceId,
					has_more: false,
				};
			}
			const rows = await findMany(
				"price_tiers",
				after
					? [...finite, { field: "up_to", value: after.up_to, operator: "gt" }]
					: finite,
				{
					limit: pageSize + 1,
					sortBy: { field: "up_to", direction: "asc" },
				},
			);
			if (rows.length <= pageSize) {
				const infinity = await findOne("price_tiers", [
					{ field: "price_id", value: priceId },
					{ field: "up_to", value: null },
				]);
				if (infinity) rows.push(infinity);
			}
			return {
				object: "list" as const,
				data: await hydrateTiers(rows.slice(0, pageSize)),
				price_id: priceId,
				has_more: rows.length > pageSize,
			};
		},

		deletePriceTiersByPrice: async (priceId: string): Promise<void> => {
			await removeMany("price_tiers", [{ field: "price_id", value: priceId }]);
		},

		lockPriceTiersForChange: async (priceId: string): Promise<void> => {
			await findMany("prices", [{ field: "id", value: priceId }], {
				limit: 1,
				lock: "update",
			});
			const live =
				(await findLiveSubscriptionWithItems([
					{ field: "price_id", value: priceId },
					{ field: "ended_at", value: null },
				])) ??
				(await findSubscriptionBillingEndedItems([
					{ field: "price_id", value: priceId },
				]));
			if (live) {
				throw new ApiError(
					`Price '${addPrefix("prices", priceId)}' is used by subscription '${addPrefix("subscriptions", live.id)}' in ${live.status} status, so its tiers cannot change`,
					"PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
					409,
					{ subscription_id: addPrefix("subscriptions", live.id) },
				);
			}
		},

		replacePriceTiers: async (
			priceId: string,
			tiers: PriceTierCreateRequest[],
		): Promise<PriceTierResponse[]> => {
			const price = await findOne("prices", [{ field: "id", value: priceId }]);

			if (!price) {
				throw new Error(`Price not found: ${priceId}`);
			}

			if (price.model !== Model.TIERED && price.model !== Model.VOLUME) {
				throw new Error(
					"Price tiers only allowed for TIERED or VOLUME pricing models",
				);
			}

			if (tiers.length === 0) {
				throw new Error("At least one tier is required");
			}

			const finiteTiers = tiers.filter(
				(t) => t.up_to !== null && t.up_to !== undefined,
			);
			const infiniteTiers = tiers.filter(
				(t) => t.up_to === null || t.up_to === undefined,
			);

			if (infiniteTiers.length !== 1) {
				throw new Error("Exactly one tier must have up_to: null");
			}

			const sortedFinite = [...finiteTiers].sort((a, b) => a.up_to! - b.up_to!);

			for (let i = 0; i < sortedFinite.length; i++) {
				if (sortedFinite[i]!.up_to! <= 0) {
					throw new Error("up_to must be positive");
				}
				if (i > 0 && sortedFinite[i]!.up_to === sortedFinite[i - 1]!.up_to) {
					throw new Error("Duplicate up_to values not allowed");
				}
			}

			const sortedTiers = [...sortedFinite, ...infiniteTiers];

			return runWithTransaction(adapter, async () => {
				await removeMany("price_tiers", [
					{ field: "price_id", value: priceId },
				]);

				const created: PriceTierResponse[] = [];
				for (const tier of sortedTiers) {
					const result = await create("price_tiers", {
						price_id: priceId,
						currency: price.currency,
						up_to: tier.up_to ?? null,
						unit_amount: tier.unit_amount,
						flat_amount: tier.flat_amount ?? 0,
					});
					const options = await writeTierCurrencyOptions(
						result.id,
						tier.currency_options,
					);
					created.push(priceTierResponse(result, options));
				}
				return created;
			});
		},
	};
};
