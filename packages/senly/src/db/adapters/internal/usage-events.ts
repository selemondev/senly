import { ApiError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	MAX_METER_VALUE,
	MS_PER_DAY,
} from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	meterResponse,
	usageEventResponse,
} from "@/core/db/adapters/internal/responses/usage";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import {
	applyEventToRollups,
	bucketStartOf,
	isJsonSubset,
	meterAcceptsEvent,
	readMeterProperty,
	readUniqueMeterValue,
	recountRollupBucket,
} from "@/core/metering/rollups";
import type {
	MeterUsageResponse,
	UsageEventCreate,
	UsageEventListResponse,
	UsageEventResponse,
} from "@/core/schemas";
import type {
	AdapterList,
	InternalAdapter,
	UsageWriteOptions,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbMeter } from "@/core/types/db/schema/db";

type UsageEventsMethodKeys =
	| "createUsageEvent"
	| "findUsageEventById"
	| "cancelUsageEvent"
	| "findUsageEventByIdempotencyKey"
	| "listUsageEvents"
	| "getMeterUsage"
	| "getMeterUsages";

export const createUsageEventsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, UsageEventsMethodKeys> => {
	const {
		adapter,
		billingThresholds,
		create,
		findLiveMeterCreditRemainders,
		findMany,
		findOne,
		invoicedItemForUsage,
		keysetPage,
		liveMeterCredits,
		measuredMeterUsage,
		meterCreditLiveAfter,
		rollupOps,
		update,
		usageAlerts,
	} = ctx;

	const meterUsages = async (
		customerId: string,
		periods: { meter_id: string; period_start: Date; period_end: Date }[],
	) => {
		const ids = [
			...new Set(periods.map((period) => stripPrefix(period.meter_id))),
		];
		if (ids.length === 0) return [];
		const meters = new Map(
			(
				await findMany(
					"meters",
					[{ field: "id", value: ids, operator: "in" }],
					{
						limit: ids.length,
					},
				)
			).map((meter) => [meter.id, meter]),
		);
		const remainders = await findLiveMeterCreditRemainders(customerId, ids);
		const live = liveMeterCredits(customerId);
		const usages: ({ meter: DbMeter; usage: MeterUsageResponse } | null)[] = [];
		for (const period of periods) {
			const meter = meters.get(stripPrefix(period.meter_id));
			if (!meter) {
				usages.push(null);
				continue;
			}
			const measuredUsage = await measuredMeterUsage(
				meter,
				customerId,
				period.period_start,
				period.period_end,
			);
			const storedCredits = remainders
				.filter(
					(remainder) =>
						remainder.meter_id === meter.id &&
						meterCreditLiveAfter(remainder, period.period_end),
				)
				.reduce((sum, remainder) => sum + remainder.remaining, 0);
			const creditedUsage = Math.min(measuredUsage, storedCredits);
			usages.push({
				meter,
				usage: {
					object: "meter_usage",
					meter_id: addPrefix("meters", meter.id),
					customer_id: addPrefix("customers", customerId),
					period_start: Math.floor(period.period_start.getTime() / 1000),
					period_end: Math.floor(period.period_end.getTime() / 1000),
					measured_usage: measuredUsage,
					available_credits: await live(meter, storedCredits),
					credited_usage: creditedUsage,
					billable_usage: measuredUsage - creditedUsage,
				},
			});
		}
		return usages;
	};

	return {
		createUsageEvent: async (
			input: UsageEventCreate,
			options?: UsageWriteOptions,
		): Promise<UsageEventResponse> => {
			const customer =
				options?.resolved?.customer ??
				(await findOne("customers", [
					{ field: "external_id", value: input.external_customer_id },
					{ field: "deleted", value: false },
				]));
			if (!customer) {
				throw new ApiError(
					`Customer with external_id '${input.external_customer_id}' not found`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			const replayKey: Where[] = [
				{ field: "customer_id", value: customer.id },
				{ field: "name", value: input.event_name },
				{ field: "idempotency_key", value: input.idempotency_key },
			];
			if (!options?.resolved) {
				const existing = await findOne("usage_events", replayKey);
				if (existing) return usageEventResponse(existing);
			}

			const activeMeters =
				options?.resolved?.meters ??
				(await findMany("meters", [
					{ field: "event_name", value: input.event_name },
					{ field: "active", value: true },
				]));
			if (activeMeters.length === 0) {
				throw new ApiError(
					`No active meter accepts event '${input.event_name}'`,
					"NO_ACTIVE_METER",
					400,
				);
			}
			const acceptingMeterIds = new Set<string>();
			for (const meter of activeMeters) {
				if (meter.filter && !isJsonSubset(meter.filter, input.properties)) {
					continue;
				}
				acceptingMeterIds.add(meter.id);
				const property = meter.aggregation_property;
				if (meter.aggregation === "COUNT" || !property) continue;
				if (meter.aggregation === "UNIQUE_COUNT") {
					if (readUniqueMeterValue(input.properties, property) === undefined) {
						throw new ApiError(
							`Event property '${property}' must be a string or an integer`,
							"INVALID_METER_PROPERTY",
							400,
						);
					}
					continue;
				}
				const value = readMeterProperty(input.properties, property);
				if (value === undefined || value > MAX_METER_VALUE) {
					throw new ApiError(
						`Event property '${property}' must be an integer from 0 to ${MAX_METER_VALUE}`,
						"INVALID_METER_PROPERTY",
						400,
					);
				}
			}
			try {
				const result = await runWithTransaction(
					adapter,
					async () => {
						const closedItem = await invoicedItemForUsage(
							customer.id,
							input.timestamp,
							acceptingMeterIds,
						);
						if (closedItem) {
							throw new ApiError(
								`Event timestamp ${input.timestamp.toISOString()} falls before the open billing period of subscription ${addPrefix("subscriptions", closedItem.subscription_id)}, which is already invoiced`,
								"TIMESTAMP_IN_INVOICED_PERIOD",
								400,
							);
						}
						const checkUsageCaps = await usageAlerts.guardUsageCaps(
							{ customer_id: customer.id, meter_ids: [...acceptingMeterIds] },
							input.timestamp,
							{ properties: input.properties },
						);
						const created = await create("usage_events", {
							external_customer_id: input.external_customer_id,
							customer_id: customer.id,
							name: input.event_name,
							properties: input.properties,
							idempotency_key: input.idempotency_key,
							timestamp: input.timestamp,
						});
						await applyEventToRollups(adapter, rollupOps, created);
						const evaluations = await checkUsageCaps();
						options?.onUsageAlertsMeasured?.(evaluations);
						return created;
					},
					{ nested: "savepoint", requireTransaction: true },
				);
				return usageEventResponse(result);
			} catch (error) {
				if (!isUniqueConstraintViolation(error)) throw error;
				const raced = await findOne("usage_events", replayKey);
				if (!raced) throw error;
				return usageEventResponse(raced);
			}
		},

		findUsageEventById: async (eventId: string) => {
			const result = await findOne("usage_events", [
				{ field: "id", value: eventId },
			]);
			return result ? usageEventResponse(result) : null;
		},

		cancelUsageEvent: async (eventId: string) => {
			const event = await findOne("usage_events", [
				{ field: "id", value: eventId },
			]);
			if (!event) return null;
			if (event.canceled_at) return usageEventResponse(event);
			const meterEventId = addPrefix("usage_events", event.id);
			if (realClock.now().getTime() - event.created_at.getTime() > MS_PER_DAY) {
				throw new ApiError(
					`Meter event ${meterEventId} was recorded more than 24 hours ago and can no longer be canceled`,
					"METER_EVENT_CANCEL_WINDOW_CLOSED",
					409,
					{
						meter_event_id: meterEventId,
						created_at: toUnix(event.created_at),
					},
				);
			}
			const meters = (
				await findMany("meters", [{ field: "event_name", value: event.name }], {
					limit: 1000,
					sortBy: { field: "id", direction: "asc" },
				})
			).filter((meter) => meterAcceptsEvent(meter, event.properties));
			const meterIds = new Set(meters.map((meter) => meter.id));
			return runWithTransaction(
				adapter,
				async () => {
					const invoiced = event.customer_id
						? ((
								await invoicedItemForUsage(
									event.customer_id,
									event.timestamp,
									meterIds,
								)
							)?.subscription_id ??
							(await billingThresholds.invoicedUsage(
								event.customer_id,
								event.timestamp,
								meterIds,
							)))
						: null;
					if (invoiced) {
						const subscription = addPrefix("subscriptions", invoiced);
						throw new ApiError(
							`Meter event ${meterEventId} falls in a billing period of subscription ${subscription} that is already invoiced`,
							"METER_EVENT_PERIOD_INVOICED",
							409,
							{ meter_event_id: meterEventId, subscription_id: subscription },
						);
					}
					const canceled = await update(
						"usage_events",
						[
							{ field: "id", value: event.id },
							{ field: "canceled_at", value: null },
						],
						{ canceled_at: now() },
					);
					if (canceled && event.customer_id) {
						const bucketStart = bucketStartOf(event.timestamp);
						for (const meter of meters) {
							await recountRollupBucket(
								adapter,
								rollupOps,
								meter,
								event.customer_id,
								bucketStart,
							);
						}
					}
					const current =
						canceled ??
						(await findOne("usage_events", [{ field: "id", value: event.id }]));
					return current ? usageEventResponse(current) : null;
				},
				{ requireTransaction: true },
			);
		},

		findUsageEventByIdempotencyKey: async (
			customerId: string,
			eventName: string,
			idempotencyKey: string,
		) => {
			const result = await findOne("usage_events", [
				{ field: "customer_id", value: stripPrefix(customerId) },
				{ field: "name", value: eventName },
				{ field: "idempotency_key", value: idempotencyKey },
			]);
			return result ? usageEventResponse(result) : null;
		},

		listUsageEvents: async (
			limit,
			startingAfter,
			endingBefore,
			where,
			order,
		): Promise<AdapterList<UsageEventListResponse>> => {
			const filters: Where[] = [{ field: "canceled_at", value: null }];
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.external_customer_id) {
				filters.push({
					field: "external_customer_id",
					value: where.external_customer_id,
				});
			}
			if (where?.event_name) {
				filters.push({ field: "name", value: where.event_name });
			}
			if (where?.timestamp_gte) {
				filters.push({
					field: "timestamp",
					value: where.timestamp_gte,
					operator: "gte",
				});
			}
			if (where?.timestamp_lte) {
				filters.push({
					field: "timestamp",
					value: where.timestamp_lte,
					operator: "lte",
				});
			}
			const { rows, hasMore } = await keysetPage(
				"usage_events",
				filters,
				{ field: "timestamp", direction: order ?? "desc" },
				{ limit, startingAfter, endingBefore },
			);
			return {
				object: "list",
				data: rows.map(usageEventResponse),
				has_more: hasMore,
			};
		},

		getMeterUsage: async (
			meterId,
			customerId,
			periodStart,
			periodEnd,
		): Promise<MeterUsageResponse> => {
			const [found] = await meterUsages(customerId, [
				{ meter_id: meterId, period_start: periodStart, period_end: periodEnd },
			]);
			if (!found) throw new Error(`Meter ${meterId} not found`);
			return found.usage;
		},

		getMeterUsages: async (customerId, periods) =>
			(await meterUsages(customerId, periods)).map((found) =>
				found
					? { meter: meterResponse(found.meter), usage: found.usage }
					: null,
			),
	};
};
