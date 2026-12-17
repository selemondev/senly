import { ApiError } from "@senly/errors";
import { SeatStatus } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	createTimestampPair,
	subscriptionItemGone,
} from "@/core/db/adapters/internal/adapter-shared";
import { REVOCABLE_SEAT_STATUSES } from "@/core/db/adapters/internal/adapter-statuses";
import {
	subscriptionItemBasicResponse,
	subscriptionSeatResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { usageRecordResponse } from "@/core/db/adapters/internal/responses/usage";
import { carriesLastEverReading } from "@/core/db/adapters/internal/usage-math";
import { addPrefix } from "@/core/db/utils";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import type {
	SubscriptionSeatListResponse,
	SubscriptionSeatResponse,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbSubscriptionItemInsert } from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

type SubscriptionItemsMethodKeys =
	| "createSubscriptionItem"
	| "findSubscriptionItemById"
	| "updateSubscriptionItem"
	| "deleteSubscriptionItem"
	| "listSubscriptionItems"
	| "findSubscriptionItemsBySubscription"
	| "countAssignedSubscriptionSeats"
	| "assignSubscriptionSeat"
	| "findSubscriptionSeatById"
	| "revokeSubscriptionSeat"
	| "listSubscriptionSeats"
	| "findUsageRecordsBySubscriptionItem";

export const createSubscriptionItemsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, SubscriptionItemsMethodKeys> => {
	const {
		adapter,
		billingThresholds,
		count,
		create,
		cursorPage,
		endOrRemoveSubscriptionItem,
		findAll,
		findMany,
		findOne,
		lockModifiableSubscription,
		prorateItemChange,
		refuseIncompleteTierSets,
		refuseLiveItemOnPrice,
		refuseSharedMeterItem,
		update,
	} = ctx;

	return {
		createSubscriptionItem: async ({
			proration_behavior: prorationBehavior,
			...item
		}: {
			price_id: string;
			quantity: number;
			subscription_id: string;
			metadata?: Metadata;
			proration_behavior?: string;
		}) =>
			runWithTransaction(adapter, async () => {
				const price = await findOne("prices", [
					{ field: "id", value: item.price_id },
				]);
				if (!price) throw new Error(`Price ${item.price_id} not found`);
				await lockModifiableSubscription(item.subscription_id);
				const subscription = await findOne("subscriptions", [
					{ field: "id", value: item.subscription_id },
				]);
				if (subscription) {
					const resolved = await findPriceAmountIn(
						adapter,
						price.id,
						subscription.currency,
					);
					if (!resolved) {
						throw new ApiError(
							`Price '${item.price_id}' has no amount configured for currency ${subscription.currency}`,
							"CURRENCY_MISMATCH",
							400,
							{ currency: subscription.currency },
						);
					}
				}
				await refuseLiveItemOnPrice(item.subscription_id, price.id, null);
				await refuseIncompleteTierSets([price]);
				await refuseSharedMeterItem(item.subscription_id, price.meter_id, true);
				const previousItems = await findMany("subscription_items", [
					{ field: "subscription_id", value: item.subscription_id },
					{ field: "ended_at", value: null },
				]);
				const siblingPrices =
					previousItems.length > 0
						? await findMany("prices", [
								{
									field: "id",
									value: previousItems.map((previous) => previous.price_id),
									operator: "in",
								},
							])
						: [];
				for (const sibling of siblingPrices) {
					if (
						sibling.billing_interval !== price.billing_interval ||
						(sibling.billing_interval_count ?? 1) !==
							(price.billing_interval_count ?? 1)
					) {
						throw new ApiError(
							`Price '${addPrefix("prices", price.id)}' billing interval does not match the subscription cadence`,
							"PRICE_BILLING_INTERVAL_MISMATCH",
							400,
						);
					}
				}
				await billingThresholds.refuseUnsupportedItemPrices(
					item.subscription_id,
					[...previousItems.map((previous) => previous.price_id), price.id],
				);
				const itemTimestamps = createTimestampPair();
				const result = await create("subscription_items", {
					...item,
					meter_id: price.meter_id,
					metadata: item.metadata ?? {},
					...itemTimestamps,
				});
				await prorateItemChange(
					item.subscription_id,
					previousItems,
					[...previousItems, result],
					prorationBehavior,
				);
				return subscriptionItemBasicResponse(result);
			}),

		findSubscriptionItemById: async (itemId) => {
			const item = await findOne("subscription_items", [
				{ field: "id", value: itemId },
				{ field: "ended_at", value: null },
			]);
			if (!item) return null;
			return subscriptionItemBasicResponse(item);
		},

		updateSubscriptionItem: async (
			itemId: string,
			{
				proration_behavior: prorationBehavior,
				...data
			}: {
				price_id?: string;
				quantity?: number;
				metadata?: Metadata;
				proration_behavior?: string;
			},
		) =>
			runWithTransaction(adapter, async () => {
				const price = data.price_id
					? await findOne("prices", [{ field: "id", value: data.price_id }])
					: null;
				if (data.price_id && !price) {
					throw new Error(`Price ${data.price_id} not found`);
				}
				const existing = await findOne("subscription_items", [
					{ field: "id", value: itemId },
					{ field: "ended_at", value: null },
				]);
				if (!existing) {
					throw subscriptionItemGone(itemId);
				}
				await lockModifiableSubscription(existing.subscription_id);
				const locked = await findOne("subscription_items", [
					{ field: "id", value: itemId },
					{ field: "ended_at", value: null },
				]);
				if (!locked) {
					throw subscriptionItemGone(itemId);
				}
				if (price && price.id !== locked.price_id) {
					const subscription = await findOne("subscriptions", [
						{ field: "id", value: locked.subscription_id },
					]);
					if (subscription) {
						const resolved = await findPriceAmountIn(
							adapter,
							price.id,
							subscription.currency,
						);
						if (!resolved) {
							throw new ApiError(
								`Price '${data.price_id}' has no amount configured for currency ${subscription.currency}`,
								"CURRENCY_MISMATCH",
								400,
								{ currency: subscription.currency },
							);
						}
					}
					await refuseLiveItemOnPrice(
						locked.subscription_id,
						price.id,
						locked.id,
					);
					await refuseIncompleteTierSets([price]);
				}
				await refuseSharedMeterItem(
					existing.subscription_id,
					price?.meter_id ?? null,
					price !== null && price.id !== locked.price_id,
				);
				const previousItems = await findMany("subscription_items", [
					{ field: "subscription_id", value: existing.subscription_id },
					{ field: "ended_at", value: null },
				]);
				if (price && price.id !== locked.price_id) {
					const siblingIds = previousItems
						.filter((previous) => previous.id !== locked.id)
						.map((previous) => previous.price_id);
					const siblingPrices =
						siblingIds.length > 0
							? await findMany("prices", [
									{ field: "id", value: siblingIds, operator: "in" },
								])
							: [];
					for (const sibling of siblingPrices) {
						if (
							sibling.billing_interval !== price.billing_interval ||
							(sibling.billing_interval_count ?? 1) !==
								(price.billing_interval_count ?? 1)
						) {
							throw new ApiError(
								`Price '${addPrefix("prices", price.id)}' billing interval does not match the subscription cadence`,
								"PRICE_BILLING_INTERVAL_MISMATCH",
								400,
							);
						}
					}
				}
				if (price && price.id !== locked.price_id) {
					await billingThresholds.refuseUnsupportedItemPrices(
						locked.subscription_id,
						[
							...previousItems
								.filter((previous) => previous.id !== locked.id)
								.map((previous) => previous.price_id),
							price.id,
						],
					);
				}
				const previousPrice =
					price && !locked.meter_id
						? await findOne("prices", [{ field: "id", value: locked.price_id }])
						: null;
				const previousMeterId =
					locked.meter_id ??
					(previousPrice?.type === "METERED" ? previousPrice.meter_id : null);
				const leavesMeter =
					!!price &&
					!!previousMeterId &&
					(price.type !== "METERED" || price.meter_id !== previousMeterId);
				const leavesReportedUsage =
					!!price &&
					!previousMeterId &&
					price.id !== locked.price_id &&
					!(
						carriesLastEverReading(previousPrice) &&
						carriesLastEverReading(price)
					) &&
					!!(await findOne("usage_records", [
						{ field: "subscription_item_id", value: locked.id },
						...(carriesLastEverReading(previousPrice)
							? []
							: [{ field: "price_id", value: locked.price_id }]),
					]));
				if (leavesMeter || leavesReportedUsage) {
					await create("subscription_items", {
						subscription_id: locked.subscription_id,
						price_id: locked.price_id,
						meter_id: locked.meter_id,
						quantity: locked.quantity,
						metadata: locked.metadata ?? {},
						ended_at: now(),
						copied_from_item_id: locked.id,
						...createTimestampPair(),
					});
				}
				const patch: Partial<DbSubscriptionItemInsert> = { ...data };
				if (price) {
					patch.meter_id = price.meter_id;
				}
				const result = await update(
					"subscription_items",
					[{ field: "id", value: itemId }],
					patch,
				);

				if (!result) {
					throw subscriptionItemGone(itemId);
				}

				if (data.quantity !== undefined) {
					const assigned = await count("subscription_seats", [
						{ field: "subscription_item_id", value: itemId },
						{ field: "status", value: SeatStatus.ASSIGNED },
					]);
					if (assigned > data.quantity) {
						throw new ApiError(
							`Quantity ${data.quantity} is below the ${assigned} seats assigned to this subscription item`,
							"SEAT_QUANTITY_BELOW_ASSIGNED",
							409,
						);
					}
				}

				await prorateItemChange(
					existing.subscription_id,
					previousItems,
					previousItems.map((item) =>
						item.id === existing.id ? result : item,
					),
					prorationBehavior,
				);
				return subscriptionItemBasicResponse(result);
			}),

		deleteSubscriptionItem: async (
			itemId: string,
			prorationBehavior?: string,
		) =>
			runWithTransaction(adapter, async () => {
				const existing = await findOne("subscription_items", [
					{ field: "id", value: itemId },
					{ field: "ended_at", value: null },
				]);
				if (!existing) {
					throw subscriptionItemGone(itemId);
				}
				await lockModifiableSubscription(existing.subscription_id);
				const previousItems = await findMany("subscription_items", [
					{ field: "subscription_id", value: existing.subscription_id },
					{ field: "ended_at", value: null },
				]);
				if (!previousItems.some((item) => item.id === existing.id)) {
					throw subscriptionItemGone(itemId);
				}
				if (previousItems.length <= 1) {
					throw new ApiError(
						"Cannot delete the last item on a subscription. Cancel the subscription instead.",
						"LAST_ITEM",
						409,
						{ item_count: previousItems.length },
					);
				}
				await endOrRemoveSubscriptionItem(existing, now());
				await prorateItemChange(
					existing.subscription_id,
					previousItems,
					previousItems.filter((item) => item.id !== existing.id),
					prorationBehavior,
				);
				return {
					id: addPrefix("subscription_items", itemId),
					object: "subscription_item" as const,
					deleted: true as const,
				};
			}),

		listSubscriptionItems: async (
			limit,
			starting_after,
			ending_before,
			where,
		) => {
			const filters: Where[] = [{ field: "ended_at", value: null }];

			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.price_id)
				filters.push({ field: "price_id", value: where.price_id });
			const { rows: results, hasMore } = await cursorPage(
				"subscription_items",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(subscriptionItemBasicResponse),
				has_more: hasMore,
			};
		},

		findSubscriptionItemsBySubscription: async (subscriptionId) => {
			const result = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			return result.map(subscriptionItemBasicResponse);
		},

		countAssignedSubscriptionSeats: async (subscriptionItemId) => {
			return count("subscription_seats", [
				{ field: "subscription_item_id", value: subscriptionItemId },
				{ field: "status", value: SeatStatus.ASSIGNED },
			]);
		},

		assignSubscriptionSeat: async ({
			subscription_item_id,
			external_seat_id,
			customer_id,
			metadata,
		}: {
			subscription_item_id: string;
			external_seat_id: string;
			customer_id?: string | null;
			metadata?: Metadata;
		}): Promise<SubscriptionSeatResponse> => {
			const item = await update(
				"subscription_items",
				[
					{ field: "id", value: subscription_item_id },
					{ field: "ended_at", value: null },
				],
				{ updated_at: realClock.now() },
			);
			if (!item) {
				throw new ApiError(
					`No subscription item found with id: '${subscription_item_id}'`,
					"SUBSCRIPTION_ITEM_NOT_FOUND",
					404,
				);
			}
			const { quantity } = item;

			const assignedBefore = await count("subscription_seats", [
				{ field: "subscription_item_id", value: subscription_item_id },
				{ field: "status", value: SeatStatus.ASSIGNED },
			]);

			if (assignedBefore >= quantity) {
				throw new ApiError(
					`Seat limit reached: subscription item has ${assignedBefore} of ${quantity} seats assigned`,
					"SEAT_LIMIT_REACHED",
					409,
				);
			}

			const result = await create("subscription_seats", {
				subscription_item_id,
				external_seat_id,
				customer_id: customer_id ?? null,
				status: SeatStatus.ASSIGNED,
				metadata: metadata ?? {},
				...createTimestampPair(),
			});

			const assignedAfter = await count("subscription_seats", [
				{ field: "subscription_item_id", value: subscription_item_id },
				{ field: "status", value: SeatStatus.ASSIGNED },
			]);

			if (assignedAfter > quantity) {
				throw new ApiError(
					`Seat limit reached: subscription item has ${assignedAfter} of ${quantity} seats assigned`,
					"SEAT_LIMIT_REACHED",
					409,
				);
			}

			return subscriptionSeatResponse(result);
		},

		findSubscriptionSeatById: async (seatId) => {
			const seat = await findOne("subscription_seats", [
				{ field: "id", value: seatId },
			]);
			if (!seat) return null;
			return subscriptionSeatResponse(seat);
		},

		revokeSubscriptionSeat: async (seatId) => {
			const result = await update(
				"subscription_seats",
				[
					{ field: "id", value: seatId },
					{
						field: "status",
						value: REVOCABLE_SEAT_STATUSES,
						operator: "in",
					},
				],
				{ status: SeatStatus.REVOKED, revoked_at: now() },
			);
			if (!result) return null;
			return subscriptionSeatResponse(result);
		},

		listSubscriptionSeats: async (
			subscriptionItemId,
			limit,
			starting_after,
			ending_before,
			where,
		): Promise<AdapterList<SubscriptionSeatListResponse>> => {
			const filters: Where[] = [
				{ field: "subscription_item_id", value: subscriptionItemId },
			];

			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"subscription_seats",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(subscriptionSeatResponse),
				has_more: hasMore,
			};
		},

		findUsageRecordsBySubscriptionItem: async (
			subscriptionItemId,
			startDate,
			endDate,
		) => {
			const filters: Where[] = [
				{ field: "subscription_item_id", value: subscriptionItemId },
				{ field: "canceled_at", value: null },
			];
			if (startDate)
				filters.push({
					field: "recorded_at",
					value: startDate,
					operator: "gte",
				});
			if (endDate)
				filters.push({ field: "recorded_at", value: endDate, operator: "lte" });

			const results = await findAll("usage_records", filters);
			return results.map(usageRecordResponse);
		},
	};
};
