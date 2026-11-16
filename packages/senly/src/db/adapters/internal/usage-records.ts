import { ApiError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { MS_PER_DAY } from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { usageRecordResponse } from "@/core/db/adapters/internal/responses/usage";
import { addPrefix, toUnix } from "@/core/db/utils";
import type { InternalAdapter, UsageWriteOptions } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import { type Metadata } from "@/core/utils/metadata";

type UsageRecordsMethodKeys =
	| "createUsageRecord"
	| "findUsageRecordById"
	| "findUsageRecordByIdempotencyKey"
	| "cancelUsageRecord"
	| "listUsageRecords";

export const createUsageRecordsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, UsageRecordsMethodKeys> => {
	const {
		adapter,
		create,
		findMany,
		findOne,
		keysetPage,
		openUsageBoundary,
		update,
		usageAlerts,
	} = ctx;

	return {
		createUsageRecord: async (
			record: {
				subscription_item_id: string;
				quantity: number;
				recorded_at?: number;
				idempotency_key: string;
				metadata?: Metadata;
			},
			options?: UsageWriteOptions,
		) =>
			runWithTransaction(adapter, async () => {
				const unlockedItem = await findOne("subscription_items", [
					{ field: "id", value: record.subscription_item_id },
				]);
				const [subscription] = unlockedItem
					? await findMany(
							"subscriptions",
							[{ field: "id", value: unlockedItem.subscription_id }],
							{ limit: 1, lock: "share" },
						)
					: [];
				const [subscriptionItem] = await findMany(
					"subscription_items",
					[
						{ field: "id", value: record.subscription_item_id },
						{ field: "ended_at", value: null },
					],
					{ limit: 1, lock: "share" },
				);

				if (!subscriptionItem) {
					throw new Error(
						`Subscription item ${record.subscription_item_id} not found`,
					);
				}

				if (
					subscription &&
					subscription.status !== SubscriptionStatus.ACTIVE &&
					subscription.status !== SubscriptionStatus.TRIALING &&
					subscription.status !== SubscriptionStatus.PAST_DUE
				) {
					throw new ApiError(
						`Cannot report usage for a subscription in ${subscription.status} status. ` +
							`Subscription must be ACTIVE, TRIALING or PAST_DUE.`,
						"SUBSCRIPTION_NOT_ACTIVE",
						409,
						{ status: subscription.status },
					);
				}
				const price = await findOne("prices", [
					{ field: "id", value: subscriptionItem.price_id },
				]);
				if (price?.type === "METERED") {
					const priceId = addPrefix("prices", price.id);
					const meterId = price.meter_id
						? addPrefix("meters", price.meter_id)
						: null;
					throw new ApiError(
						`Price ${priceId} bills from meter events of meter ${meterId} and refuses usage records`,
						"USAGE_RECORD_ON_METERED_PRICE",
						400,
						{ price_id: priceId, meter_id: meterId },
					);
				}
				const recordedAt =
					record.recorded_at === undefined
						? now()
						: new Date(record.recorded_at * 1000);
				if (subscription && recordedAt < openUsageBoundary(subscription)) {
					const subscriptionId = addPrefix("subscriptions", subscription.id);
					const [first] = await findMany(
						"invoices",
						[
							{ field: "subscription_id", value: subscription.id },
							{ field: "period_start", value: null, operator: "ne" },
						],
						{ limit: 1, sortBy: { field: "period_start", direction: "asc" } },
					);
					const firstPeriodStart =
						first?.period_start &&
						first.period_start < subscription.current_period_start
							? first.period_start
							: subscription.current_period_start;
					throw new ApiError(
						recordedAt < firstPeriodStart
							? `recorded_at ${recordedAt.toISOString()} falls before the first billing period of subscription ${subscriptionId}, which starts at ${firstPeriodStart.toISOString()}`
							: `recorded_at ${recordedAt.toISOString()} falls before the open billing period of subscription ${subscriptionId}, which is already invoiced`,
						"RECORDED_AT_IN_INVOICED_PERIOD",
						400,
					);
				}

				const checkUsageCaps = await usageAlerts.guardUsageCaps(
					{ subscription_item_id: subscriptionItem.id },
					recordedAt,
					{ quantity: record.quantity },
				);
				const result = await create("usage_records", {
					subscription_id: subscriptionItem.subscription_id,
					subscription_item_id: record.subscription_item_id,
					price_id: subscriptionItem.price_id,
					quantity: record.quantity,
					recorded_at: recordedAt,
					idempotency_key: record.idempotency_key,
					metadata: record.metadata ?? {},
				});
				const evaluations = await checkUsageCaps();
				options?.onUsageAlertsMeasured?.(evaluations);
				return usageRecordResponse(result);
			}),

		findUsageRecordById: async (recordId: string) => {
			const result = await findOne("usage_records", [
				{ field: "id", value: recordId },
			]);
			if (!result) return null;
			return usageRecordResponse(result);
		},

		findUsageRecordByIdempotencyKey: async (key: string) => {
			const result = await findOne("usage_records", [
				{ field: "idempotency_key", value: key },
			]);
			if (!result) return null;
			return usageRecordResponse(result);
		},

		cancelUsageRecord: async (recordId: string) => {
			const record = await findOne("usage_records", [
				{ field: "id", value: recordId },
			]);
			if (!record) return null;
			if (record.canceled_at) return usageRecordResponse(record);
			const usageRecordId = addPrefix("usage_records", record.id);
			if (
				realClock.now().getTime() - record.created_at.getTime() >
				MS_PER_DAY
			) {
				throw new ApiError(
					`Usage record ${usageRecordId} was recorded more than 24 hours ago and can no longer be canceled`,
					"USAGE_RECORD_CANCEL_WINDOW_CLOSED",
					409,
					{
						usage_record_id: usageRecordId,
						created_at: toUnix(record.created_at),
					},
				);
			}
			return runWithTransaction(
				adapter,
				async () => {
					const [subscription] = await findMany(
						"subscriptions",
						[{ field: "id", value: record.subscription_id }],
						{ limit: 1, lock: "share" },
					);
					if (
						subscription &&
						record.recorded_at < openUsageBoundary(subscription)
					) {
						const subscriptionId = addPrefix("subscriptions", subscription.id);
						throw new ApiError(
							`Usage record ${usageRecordId} falls in a billing period of subscription ${subscriptionId} that is already invoiced`,
							"USAGE_RECORD_PERIOD_INVOICED",
							409,
							{
								usage_record_id: usageRecordId,
								subscription_id: subscriptionId,
							},
						);
					}
					const canceled = await update(
						"usage_records",
						[
							{ field: "id", value: record.id },
							{ field: "canceled_at", value: null },
						],
						{ canceled_at: now() },
					);
					const current =
						canceled ??
						(await findOne("usage_records", [
							{ field: "id", value: record.id },
						]));
					return current ? usageRecordResponse(current) : null;
				},
				{ requireTransaction: true },
			);
		},

		listUsageRecords: async (
			limit: number | undefined,
			startingAfter: string | undefined,
			endingBefore: string | undefined,
			where:
				| {
						subscription_id?: string;
						subscription_item_id?: string;
						recorded_at_gte?: number;
						recorded_at_lte?: number;
				  }
				| undefined,
		) => {
			const filters: Where[] = [{ field: "canceled_at", value: null }];

			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.subscription_item_id)
				filters.push({
					field: "subscription_item_id",
					value: where.subscription_item_id,
				});
			if (where?.recorded_at_gte !== undefined)
				filters.push({
					field: "recorded_at",
					value: new Date(where.recorded_at_gte * 1000),
					operator: "gte",
				});
			if (where?.recorded_at_lte !== undefined)
				filters.push({
					field: "recorded_at",
					value: new Date(where.recorded_at_lte * 1000),
					operator: "lte",
				});
			const { rows, hasMore } = await keysetPage(
				"usage_records",
				filters,
				{ field: "recorded_at", direction: "desc" },
				{ limit, startingAfter, endingBefore },
			);
			return {
				object: "list" as const,
				data: rows.map(usageRecordResponse),
				has_more: hasMore,
			};
		},
	};
};
