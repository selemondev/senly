import { ApiError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { SUBSCRIPTION_ITEM_PAGE } from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import { meterResponse } from "@/core/db/adapters/internal/responses/usage";
import { addPrefix } from "@/core/db/utils";
import { isJsonSubset, rebuildMeterRollups } from "@/core/metering/rollups";
import type {
	MeterCreate,
	MeterListResponse,
	MeterResponse,
	MeterUpdate,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbMeterInsert } from "@/core/types/db/schema/db";

type MetersMethodKeys =
	| "createMeter"
	| "rebuildMeterUsageRollups"
	| "findMeterById"
	| "findMeterBySlug"
	| "findMetersBySlugs"
	| "updateMeter"
	| "listMeters";

export const createMetersMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, MetersMethodKeys> => {
	const {
		adapter,
		create,
		cursorPage,
		findLiveSubscriptionWithItems,
		findMany,
		findOne,
		findSubscriptionBillingEndedItems,
		rollupOps,
		update,
	} = ctx;

	return {
		createMeter: async (input: MeterCreate): Promise<MeterResponse> => {
			const timestamps = createTimestampPair();
			const result = await create("meters", {
				name: input.name,
				slug: input.slug,
				event_name: input.event_name,
				filter: input.filter ?? null,
				aggregation: input.aggregation,
				aggregation_property: input.aggregation_property ?? null,
				active: input.active,
				metadata: input.metadata ?? {},
				...timestamps,
			});
			return meterResponse(result);
		},

		rebuildMeterUsageRollups: async (
			meterId: string,
			customerId?: string,
			markReady?: boolean,
		) =>
			rebuildMeterRollups(adapter, rollupOps, meterId, {
				customerId,
				markReady,
			}),

		findMeterById: async (meterId: string) => {
			const result = await findOne("meters", [{ field: "id", value: meterId }]);
			return result ? meterResponse(result) : null;
		},

		findMeterBySlug: async (slug: string) => {
			const result = await findOne("meters", [{ field: "slug", value: slug }]);
			return result ? meterResponse(result) : null;
		},

		findMetersBySlugs: async (slugs: string[]) => {
			if (slugs.length === 0) return [];
			const results = await findMany(
				"meters",
				[{ field: "slug", value: slugs, operator: "in" }],
				{ limit: slugs.length },
			);
			return results.map(meterResponse);
		},

		updateMeter: async (meterId: string, input: MeterUpdate) => {
			const existing = await findOne("meters", [
				{ field: "id", value: meterId },
			]);
			if (!existing) throw new Error(`Meter ${meterId} not found`);
			const existingFilter = existing.filter ?? null;
			const billingFieldChanged =
				(input.event_name !== undefined &&
					input.event_name !== existing.event_name) ||
				(input.filter !== undefined &&
					!(
						isJsonSubset(input.filter, existingFilter) &&
						isJsonSubset(existingFilter, input.filter)
					)) ||
				(input.aggregation !== undefined &&
					input.aggregation !== existing.aggregation) ||
				(input.aggregation_property !== undefined &&
					input.aggregation_property !== existing.aggregation_property);
			if (billingFieldChanged) {
				const inUse =
					(await findOne("prices", [{ field: "meter_id", value: meterId }])) ??
					(await findOne("subscription_items", [
						{ field: "meter_id", value: meterId },
					]));
				if (inUse) {
					throw new ApiError(
						`Meter ${meterId} is used by a price, so its event_name, filter, aggregation and aggregation_property cannot change`,
						"METER_IN_USE",
						409,
					);
				}
			}
			const aggregation = input.aggregation ?? existing.aggregation;
			const aggregationProperty =
				input.aggregation_property !== undefined
					? input.aggregation_property
					: existing.aggregation_property;
			if (
				(aggregation === "COUNT" && aggregationProperty !== null) ||
				(aggregation !== "COUNT" && !aggregationProperty)
			) {
				throw new Error(
					"COUNT cannot have aggregation_property; all other aggregations require it",
				);
			}
			const updated = await runWithTransaction(adapter, async () => {
				if (input.active === false && existing.active) {
					await findMany("meters", [{ field: "id", value: meterId }], {
						limit: 1,
						lock: "update",
					});
					for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
						const prices = await findMany(
							"prices",
							[{ field: "meter_id", value: meterId }],
							{
								limit: SUBSCRIPTION_ITEM_PAGE,
								offset,
								sortBy: { field: "id", direction: "asc" },
							},
						);
						if (prices.length === 0) break;
						const priceFilter: Where = {
							field: "price_id",
							value: prices.map((price) => price.id),
							operator: "in",
						};
						const live =
							(await findLiveSubscriptionWithItems([
								priceFilter,
								{ field: "ended_at", value: null },
							])) ?? (await findSubscriptionBillingEndedItems([priceFilter]));
						if (live) {
							throw new ApiError(
								`Meter ${addPrefix("meters", meterId)} is billed by subscription ${addPrefix("subscriptions", live.id)} in ${live.status} status, so it cannot be deactivated`,
								"METER_IN_USE",
								409,
								{ subscription_id: addPrefix("subscriptions", live.id) },
							);
						}
						if (prices.length < SUBSCRIPTION_ITEM_PAGE) break;
					}
				}
				const patch: Partial<DbMeterInsert> = {
					name: input.name,
					event_name: input.event_name,
					filter: input.filter,
					aggregation: input.aggregation,
					aggregation_property: input.aggregation_property,
					active: input.active,
					metadata: input.metadata,
					updated_at: realClock.now(),
				};
				if (billingFieldChanged) {
					patch.rollups_ready_at = null;
				}
				const result = await update(
					"meters",
					[{ field: "id", value: meterId }],
					patch,
				);
				if (!result) throw new Error(`Meter ${meterId} not found`);
				return result;
			});
			return meterResponse(updated);
		},

		listMeters: async (
			limit,
			startingAfter,
			endingBefore,
			where,
			order,
		): Promise<AdapterList<MeterListResponse>> => {
			const filters: Where[] = [];
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			if (where?.event_name) {
				filters.push({ field: "event_name", value: where.event_name });
			}
			const { rows: results, hasMore } = await cursorPage("meters", filters, {
				limit,
				startingAfter,
				endingBefore,
				order,
			});
			return {
				object: "list",
				data: results.map(meterResponse),
				has_more: hasMore,
			};
		},
	};
};
