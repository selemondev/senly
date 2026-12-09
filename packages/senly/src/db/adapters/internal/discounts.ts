import { ApiError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	discountRedemptionResponse,
	discountResponse,
	formatDiscountCurrencyOptions,
} from "@/core/db/adapters/internal/responses/catalog";
import { addPrefix } from "@/core/db/utils";
import { discountAvailability } from "@/core/discounts/availability";
import { setDiscountCurrencyOption } from "@/core/discounts/currency-options";
import type {
	DiscountCreateRequest,
	DiscountRedemptionListResponse,
	DiscountRedemptionResponse,
	DiscountResponse,
	DiscountUpdateRequest,
} from "@/core/schemas";
import { discountCreateColumns } from "@/core/schemas/versions/2026-11-26/api/discount.schema";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import { type Metadata } from "@/core/utils/metadata";

import type { ListOrder } from "./pagination";

type DiscountsMethodKeys =
	| "createDiscount"
	| "findDiscountById"
	| "findDiscountByCode"
	| "updateDiscount"
	| "deleteDiscount"
	| "listDiscounts"
	| "addDiscountProducts"
	| "removeDiscountProducts"
	| "findDiscountProductIds"
	| "addDiscountPrices"
	| "removeDiscountPrices"
	| "findDiscountPriceIds"
	| "addDiscountCustomers"
	| "removeDiscountCustomers"
	| "findDiscountCustomerIds"
	| "createDiscountRedemption"
	| "findDiscountRedemptionById"
	| "listDiscountRedemptions"
	| "countDiscountRedemptions";

export const createDiscountsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, DiscountsMethodKeys> => {
	const {
		adapter,
		count,
		countBy,
		create,
		cursorPage,
		findMany,
		findOne,
		remove,
		update,
	} = ctx;

	const loadDiscountOptionsById = async (
		discountIds: readonly string[],
	): Promise<Map<string, DiscountResponse["currency_options"]>> => {
		const unique = [...new Set(discountIds)];
		if (unique.length === 0) return new Map();
		const rows = await findMany("discount_currency_options", [
			{ field: "discount_id", operator: "in", value: unique },
		]);
		const grouped = new Map<string, typeof rows>();
		for (const row of rows) {
			const list = grouped.get(row.discount_id) ?? [];
			list.push(row);
			grouped.set(row.discount_id, list);
		}
		return new Map(
			[...grouped.entries()].map(([id, list]) => [
				id,
				formatDiscountCurrencyOptions(list),
			]),
		);
	};

	const writeDiscountCurrencyOptions = async (
		discountId: string,
		currencyOptions: DiscountCreateRequest["currency_options"],
	): Promise<DiscountResponse["currency_options"]> => {
		if (!currencyOptions) return {};
		for (const [currency, option] of Object.entries(currencyOptions)) {
			if (!option) continue;
			await setDiscountCurrencyOption(adapter, {
				discount_id: discountId,
				currency,
				amount_off: option.amount_off ?? null,
				minimum_amount: option.minimum_amount ?? 0,
				maximum_discount_amount: option.maximum_discount_amount ?? 0,
			});
		}
		const loaded = await loadDiscountOptionsById([discountId]);
		return loaded.get(discountId) ?? {};
	};

	return {
		createDiscount: async (
			discount: DiscountCreateRequest,
		): Promise<DiscountResponse> => {
			return runWithTransaction(adapter, async () => {
				const timestamps = createTimestampPair();
				const {
					product_ids,
					price_ids,
					customer_ids,
					starts_at,
					expires_at,
					metadata,
					currency_options,
					...row
				} = discount;

				const response = await create("discounts", {
					...row,
					...discountCreateColumns(row),
					deleted: false,
					starts_at:
						starts_at === undefined ? undefined : new Date(starts_at * 1000),
					expires_at:
						expires_at === undefined ? undefined : new Date(expires_at * 1000),
					metadata: metadata ?? {},
					...timestamps,
				});

				const storedOptions = await writeDiscountCurrencyOptions(
					response.id,
					currency_options,
				);

				for (const product_id of product_ids ?? []) {
					await create("discount_products", {
						discount_id: response.id,
						product_id,
					});
				}

				for (const price_id of price_ids ?? []) {
					await create("discount_prices", {
						discount_id: response.id,
						price_id,
					});
				}

				for (const customer_id of customer_ids ?? []) {
					await create("discount_customers", {
						discount_id: response.id,
						customer_id,
					});
				}
				return discountResponse(
					{
						...response,
						valid: discountAvailability(response, now()) === "available",
						times_redeemed: 0,
					},
					storedOptions,
				);
			});
		},

		findDiscountById: async (
			discountId: string,
		): Promise<DiscountResponse | null> => {
			const response = await findOne("discounts", [
				{ field: "id", value: discountId },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			const [times_redeemed, options] = await Promise.all([
				count("discount_redemptions", [
					{ field: "discount_id", value: response.id },
				]),
				loadDiscountOptionsById([response.id]),
			]);

			return discountResponse(
				{
					...response,
					valid: discountAvailability(response, now()) === "available",
					times_redeemed,
				},
				options.get(response.id) ?? {},
			);
		},

		findDiscountByCode: async (
			code: string,
		): Promise<DiscountResponse | null> => {
			const response = await findOne("discounts", [
				{ field: "normalized_code", value: code.trim().toUpperCase() },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			const [times_redeemed, options] = await Promise.all([
				count("discount_redemptions", [
					{ field: "discount_id", value: response.id },
				]),
				loadDiscountOptionsById([response.id]),
			]);

			return discountResponse(
				{
					...response,
					valid: discountAvailability(response, now()) === "available",
					times_redeemed,
				},
				options.get(response.id) ?? {},
			);
		},

		updateDiscount: async (
			discountId: string,
			data: DiscountUpdateRequest,
		): Promise<DiscountResponse> =>
			runWithTransaction(adapter, async () => {
				type DiscountPatch = {
					updated_at: Date;
					name?: string | null;
					description?: string | null;
					active?: boolean;
					metadata?: Metadata;
				};
				const patch: DiscountPatch = {
					updated_at: realClock.now(),
				};

				if (data.name !== undefined) patch.name = data.name ?? null;
				if (data.description !== undefined)
					patch.description = data.description ?? null;
				if (data.active !== undefined) patch.active = data.active;
				if (data.metadata !== undefined) patch.metadata = data.metadata;

				const response = await update(
					"discounts",
					[{ field: "id", value: discountId }],
					patch,
				);

				if (!response) {
					throw new Error("Discount not found");
				}

				if (data.currency_options) {
					await writeDiscountCurrencyOptions(
						response.id,
						data.currency_options,
					);
				}

				const [times_redeemed, options] = await Promise.all([
					count("discount_redemptions", [
						{ field: "discount_id", value: response.id },
					]),
					loadDiscountOptionsById([response.id]),
				]);

				return discountResponse(
					{
						...response,
						valid: discountAvailability(response, now()) === "available",
						times_redeemed,
					},
					options.get(response.id) ?? {},
				);
			}),

		deleteDiscount: async (
			discountId: string,
		): Promise<{ id: string; object: "discount"; deleted: true }> => {
			const response = await update(
				"discounts",
				[
					{ field: "id", value: discountId },
					{ field: "deleted", value: false },
				],
				{ deleted: true, deleted_at: realClock.now() },
			);

			if (!response) {
				throw new ApiError(
					`No discount found with id: '${addPrefix("discounts", discountId)}'`,
					"DISCOUNT_NOT_FOUND",
					404,
				);
			}

			return {
				id: addPrefix("discounts", response.id),
				object: "discount",
				deleted: true,
			};
		},

		listDiscounts: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: { code?: string; active?: boolean },
			order?: ListOrder,
		): Promise<{
			object: "list";
			data: DiscountResponse[];
			has_more: boolean;
		}> => {
			const filters: Where[] = [{ field: "deleted", value: false }];

			if (where?.code) {
				filters.push({
					field: "normalized_code",
					value: where.code.trim().toUpperCase(),
				});
			}
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			const { rows, hasMore } = await cursorPage("discounts", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
				order,
			});

			const ids = rows.map((d) => d.id);

			const redemptionCounts =
				ids.length === 0
					? []
					: await countBy("discount_redemptions", "discount_id", [
							{ field: "discount_id", operator: "in", value: ids },
						]);

			const countsById = new Map(
				redemptionCounts.map((r) => [String(r.key), r.count]),
			);
			const optionsById = await loadDiscountOptionsById(ids);

			const at = now();

			const data = rows.map(
				(discount) =>
					discountResponse(
						{
							...discount,
							valid: discountAvailability(discount, at) === "available",
							times_redeemed: countsById.get(discount.id) ?? 0,
						},
						optionsById.get(discount.id) ?? {},
					) satisfies DiscountResponse,
			);

			return {
				object: "list",
				data,
				has_more: hasMore,
			};
		},

		addDiscountProducts: async (
			discountId: string,
			productIds: string[],
		): Promise<void> => {
			const uniqueProductIds = Array.from(new Set(productIds));

			await runWithTransaction(adapter, async () => {
				for (const productId of uniqueProductIds) {
					await create("discount_products", {
						discount_id: discountId,
						product_id: productId,
					});
				}
			});
		},

		removeDiscountProducts: async (discountId, productIds) => {
			for (const productId of productIds) {
				await remove("discount_products", [
					{ field: "discount_id", value: discountId },
					{ field: "product_id", value: productId },
				]);
			}
		},

		findDiscountProductIds: async (discountId) => {
			const results = await findMany("discount_products", [
				{ field: "discount_id", value: discountId },
			]);
			return results.map((r) => addPrefix("products", r.product_id));
		},

		addDiscountPrices: async (
			discountId: string,
			priceIds: string[],
		): Promise<void> => {
			for (const priceId of priceIds) {
				await create("discount_prices", {
					discount_id: discountId,
					price_id: priceId,
				});
			}
		},

		removeDiscountPrices: async (discountId, priceIds) => {
			for (const priceId of priceIds) {
				await remove("discount_prices", [
					{ field: "discount_id", value: discountId },
					{ field: "price_id", value: priceId },
				]);
			}
		},

		findDiscountPriceIds: async (discountId) => {
			const results = await findMany<"discount_prices">("discount_prices", [
				{ field: "discount_id", value: discountId },
			]);

			return results.map((record) => addPrefix("prices", record.price_id));
		},

		addDiscountCustomers: async (
			discountId: string,
			customerIds: string[],
		): Promise<void> => {
			for (const customerId of customerIds) {
				await create("discount_customers", {
					discount_id: discountId,
					customer_id: customerId,
				});
			}
		},

		removeDiscountCustomers: async (discountId, customerIds) => {
			for (const customerId of customerIds) {
				await remove("discount_customers", [
					{ field: "discount_id", value: discountId },
					{ field: "customer_id", value: customerId },
				]);
			}
		},

		findDiscountCustomerIds: async (discountId) => {
			const results = await findMany("discount_customers", [
				{ field: "discount_id", value: discountId },
			]);

			return results.map((record) => {
				// SAFETY: discount_customers.customer_id is a NOT NULL uuid column.
				return addPrefix("customers", record.customer_id as string);
			});
		},

		createDiscountRedemption: async (
			redemption,
		): Promise<DiscountRedemptionResponse> => {
			return runWithTransaction(adapter, async () => {
				const discount = await findOne("discounts", [
					{ field: "id", value: redemption.discount_id },
					{ field: "deleted", value: false },
				]);

				if (!discount) {
					throw new Error("Discount not found");
				}

				const at = now();
				if (discountAvailability(discount, at) !== "available") {
					throw new Error("Discount is not valid");
				}

				await update("discounts", [{ field: "id", value: discount.id }], {
					updated_at: realClock.now(),
				});

				if (
					discount.max_uses !== null &&
					discountAvailability(
						discount,
						at,
						await count("discount_redemptions", [
							{ field: "discount_id", value: discount.id },
						]),
					) === "used_up"
				) {
					throw new Error("Discount has reached maximum uses");
				}

				if (discount.max_uses_per_customer !== null) {
					const customerRedemptions = await count("discount_redemptions", [
						{ field: "discount_id", value: discount.id },
						{ field: "customer_id", value: redemption.customer_id },
					]);

					if (customerRedemptions >= discount.max_uses_per_customer) {
						throw new Error(
							"Customer has reached maximum uses for this discount",
						);
					}
				}

				const response = await create("discount_redemptions", {
					discount_id: redemption.discount_id,
					customer_id: redemption.customer_id,
					invoice_id: redemption.invoice_id ?? null,
					subscription_id: redemption.subscription_id ?? null,
					discount_amount: redemption.discount_amount,
					currency: redemption.currency,
				});

				return discountRedemptionResponse(response);
			});
		},

		findDiscountRedemptionById: async (redemptionId) => {
			const response = await findOne("discount_redemptions", [
				{ field: "id", value: redemptionId },
			]);
			if (!response) return null;
			return discountRedemptionResponse(response);
		},

		listDiscountRedemptions: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: {
				discount_id?: string;
				customer_id?: string;
				invoice_id?: string;
				subscription_id?: string;
				discount_code_id?: string;
			},
		): Promise<AdapterList<DiscountRedemptionListResponse>> => {
			const filters: Where[] = [];
			if (where?.discount_code_id)
				filters.push({
					field: "discount_code_id",
					value: where.discount_code_id,
				});
			if (where?.discount_id)
				filters.push({ field: "discount_id", value: where.discount_id });
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.invoice_id)
				filters.push({ field: "invoice_id", value: where.invoice_id });
			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			const { rows: data, hasMore } = await cursorPage(
				"discount_redemptions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);
			return {
				object: "list",
				data: data.map((redemption) => discountRedemptionResponse(redemption)),
				has_more: hasMore,
			};
		},

		countDiscountRedemptions: async (discountId, customerId) => {
			const filters: Where[] = [{ field: "discount_id", value: discountId }];
			if (customerId) filters.push({ field: "customer_id", value: customerId });
			const response = await count("discount_redemptions", filters);
			return response;
		},
	};
};
