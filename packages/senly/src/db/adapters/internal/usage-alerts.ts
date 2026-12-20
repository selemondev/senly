import { ApiError } from "@senly/errors";
import { type CustomerStateUsageLimit, EventsEnum } from "@senly/shared";

import { now } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	UsageAlertChannel,
	UsageAlertResponse,
	UsageAlertThreshold,
} from "@/core/schemas";
import { usageAlertLimitRuleIssues } from "@/core/schemas";
import { ENTITLED_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/lifecycle";
import { fromZonedParts, zonedParts } from "@/core/subscriptions/zoned-time";
import type {
	InternalAdapter,
	UsageAlertEvaluation,
	UsageAlertTarget,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbMeter,
	DbPrice,
	DbSubscription,
	DbSubscriptionItem,
	DbUsageAlert,
} from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

import { createCursorPager } from "./pagination";

type UsageAlertMethodKeys =
	| "createUsageAlert"
	| "findUsageAlertById"
	| "updateUsageAlert"
	| "listUsageAlerts"
	| "deleteUsageAlert"
	| "evaluateUsageAlerts"
	| "hasUsageCap"
	| "findUsageLimits";

export interface UsageAlertMethodDeps {
	ops: Pick<
		AdapterOperations,
		"create" | "findOne" | "findMany" | "update" | "remove"
	>;
	measuredMeterUsage: (
		meter: DbMeter,
		customerId: string,
		periodStart: Date,
		periodEnd: Date,
	) => Promise<number>;
	reportedItemUsage: (
		price: DbPrice,
		item: DbSubscriptionItem,
		periodStart: Date,
		periodEnd: Date,
	) => Promise<number>;
	// STRUCTURAL: reads a non-negative safe integer from arbitrary JSON event properties at a dotted path.
	readMeterProperty: (
		properties: unknown,
		property: string,
	) => number | undefined;
	openUsageBoundary: (subscription: DbSubscription) => Date;
}

type Period = { start: Date; end: Date };

type AlertSource = {
	period: Period;
	calendar: boolean;
	source: { meter: DbMeter } | { price: DbPrice; item: DbSubscriptionItem };
};

export type AddedUsage = { properties: unknown } | { quantity: number };

const ALERT_PAGE = 100;

const unix = (date: Date) => Math.floor(date.getTime() / 1000);

const calendarMonth = (at: Date, zone: string): Period => {
	const { year, month } = zonedParts(at, zone);
	const midnight = { hour: 0, minute: 0, second: 0, millisecond: 0 };
	return {
		start: fromZonedParts({ year, month, day: 1, ...midnight }, zone),
		end: fromZonedParts(
			month === 12
				? { year: year + 1, month: 1, day: 1, ...midnight }
				: { year, month: month + 1, day: 1, ...midnight },
			zone,
		),
	};
};

const OPEN_PERIOD_END = new Date("9999-12-31T00:00:00.000Z");

const usagePeriod = ({ period, calendar }: AlertSource, at: Date): Period => {
	if (calendar) return period;
	return at >= period.end
		? { start: period.end, end: OPEN_PERIOD_END }
		: period;
};

const thresholdUnits = (
	threshold: UsageAlertThreshold,
	limit: number | null,
): number =>
	threshold.type === "UNITS"
		? threshold.value
		: Math.ceil(((limit ?? 0) * threshold.value) / 100);

const effectiveThresholds = (alert: DbUsageAlert): UsageAlertThreshold[] => {
	// SAFETY: thresholds is written only from usageAlertCreateSchema output.
	const configured = alert.thresholds as UsageAlertThreshold[];
	const thresholds =
		alert.stop_at_limit &&
		!configured.some(
			(threshold) => threshold.type === "PERCENT" && threshold.value === 100,
		)
			? [...configured, { type: "PERCENT" as const, value: 100 }]
			: [...configured];
	return thresholds.sort(
		(a, b) =>
			thresholdUnits(a, alert.usage_limit) -
			thresholdUnits(b, alert.usage_limit),
	);
};

export const thresholdEventKey = (
	alert: Pick<
		UsageAlertResponse,
		"id" | "customer_id" | "meter_id" | "subscription_item_id" | "limit"
	>,
	periodStart: number,
	threshold: UsageAlertThreshold,
): string =>
	[
		EventsEnum.METER_THRESHOLD_REACHED,
		stripPrefix(alert.customer_id),
		stripPrefix(alert.id),
		stripPrefix(alert.subscription_item_id ?? alert.meter_id ?? ""),
		periodStart,
		threshold.type,
		threshold.value,
		thresholdUnits(threshold, alert.limit),
	].join(":");

export const legacyThresholdEventKey = (
	alert: Pick<
		UsageAlertResponse,
		"customer_id" | "meter_id" | "subscription_item_id" | "limit"
	>,
	periodStart: number,
	threshold: UsageAlertThreshold,
): string =>
	[
		EventsEnum.METER_THRESHOLD_REACHED,
		stripPrefix(alert.customer_id),
		stripPrefix(alert.subscription_item_id ?? alert.meter_id ?? ""),
		periodStart,
		threshold.type,
		threshold.value,
		thresholdUnits(threshold, alert.limit),
	].join(":");

const usageAlertResponse = (row: DbUsageAlert): UsageAlertResponse => ({
	id: addPrefix("usage_alerts", row.id),
	object: "usage_alert",
	customer_id: addPrefix("customers", row.customer_id),
	meter_id: row.meter_id ? addPrefix("meters", row.meter_id) : null,
	subscription_item_id: row.subscription_item_id
		? addPrefix("subscription_items", row.subscription_item_id)
		: null,
	limit: row.usage_limit,
	// SAFETY: usage_alerts.thresholds is written only from usageAlertCreateSchema output.
	thresholds: row.thresholds as UsageAlertThreshold[],
	// SAFETY: usage_alerts.channels is written only from usageAlertCreateSchema output.
	channels: row.channels as UsageAlertChannel[],
	// SAFETY: usage_alerts.metadata is validated by metadataSchema before write.
	metadata: (row.metadata ?? {}) as Metadata,
	stop_at_limit: row.stop_at_limit,
	created_at: unix(row.created_at),
	updated_at: unix(row.updated_at),
});

const usageLimitReachedError = (alert: DbUsageAlert, usage: number): ApiError =>
	new ApiError(
		`Usage alert ${addPrefix("usage_alerts", alert.id)} caps usage at ${alert.usage_limit} for this period; recorded usage is ${usage}, so this usage was refused`,
		"USAGE_LIMIT_REACHED",
		409,
		{
			usage_alert_id: addPrefix("usage_alerts", alert.id),
			meter_id: alert.meter_id ? addPrefix("meters", alert.meter_id) : null,
			subscription_item_id: alert.subscription_item_id
				? addPrefix("subscription_items", alert.subscription_item_id)
				: null,
			limit: alert.usage_limit,
			usage,
		},
	);

export const createUsageAlertMethods = (deps: UsageAlertMethodDeps) => {
	const { create, findOne, findMany, update, remove } = deps.ops;
	const cursorPage = createCursorPager(deps.ops);

	const memo = <T>(
		cache: Map<string, Promise<T>>,
		key: string,
		load: () => Promise<T>,
	): Promise<T> => {
		const known = cache.get(key);
		if (known) return known;
		const loading = load();
		cache.set(key, loading);
		return loading;
	};

	const billedSubscriptionsByMeter = async (
		customerId: string,
		at: Date,
	): Promise<Map<string, DbSubscription[]>> => {
		const subscriptions = (
			await findMany(
				"subscriptions",
				[{ field: "customer_id", value: customerId }],
				{ limit: 1000 },
			)
		).filter((subscription) =>
			subscription.ended_at
				? at < subscription.ended_at &&
					deps.openUsageBoundary(subscription) < subscription.ended_at
				: ENTITLED_SUBSCRIPTION_STATUSES.has(subscription.status),
		);
		if (subscriptions.length === 0) return new Map();
		const items = (
			await findMany(
				"subscription_items",
				[
					{
						field: "subscription_id",
						value: subscriptions.map((subscription) => subscription.id),
						operator: "in",
					},
				],
				{ limit: 1000 },
			)
		).filter((item) => item.ended_at === null || at < item.ended_at);
		const priceIds = [
			...new Set(
				items.flatMap((item) => (item.meter_id ? [] : [item.price_id])),
			),
		];
		const priceMeter = new Map(
			(priceIds.length > 0
				? await findMany(
						"prices",
						[{ field: "id", value: priceIds, operator: "in" }],
						{ limit: priceIds.length },
					)
				: []
			).map((price) => [price.id, price.meter_id]),
		);
		const billing = new Map<string, Set<string>>();
		for (const item of items) {
			const meterId = item.meter_id ?? priceMeter.get(item.price_id);
			if (!meterId) continue;
			const billed = billing.get(meterId) ?? new Set<string>();
			billed.add(item.subscription_id);
			billing.set(meterId, billed);
		}
		return new Map(
			[...billing].map(([meterId, billed]) => [
				meterId,
				subscriptions.filter((subscription) => billed.has(subscription.id)),
			]),
		);
	};

	type AlertReads = {
		at: Date;
		meters: Map<string, Promise<DbMeter>>;
		billing: Map<string, Promise<Map<string, DbSubscription[]>>>;
		zones: Map<string, Promise<string>>;
	};

	const alertReads = (at: Date): AlertReads => ({
		at,
		meters: new Map(),
		billing: new Map(),
		zones: new Map(),
	});

	const meterOf = (reads: AlertReads, meterId: string): Promise<DbMeter> =>
		memo(reads.meters, meterId, async () => {
			const meter = await findOne("meters", [{ field: "id", value: meterId }]);
			if (!meter) throw new Error(`Meter ${meterId} not found`);
			return meter;
		});

	const sourceOf = async (
		alert: DbUsageAlert,
		reads: AlertReads,
	): Promise<AlertSource | null> => {
		const { at } = reads;
		if (alert.subscription_item_id) {
			const item = await findOne("subscription_items", [
				{ field: "id", value: alert.subscription_item_id },
			]);
			const subscription = item
				? await findOne("subscriptions", [
						{ field: "id", value: item.subscription_id },
					])
				: null;
			if (!item || !subscription) {
				throw new Error(
					`Subscription item ${alert.subscription_item_id} not found`,
				);
			}
			const endedAt = item.ended_at ?? subscription.ended_at;
			if (endedAt && at >= endedAt) return null;
			const period = {
				start: subscription.current_period_start,
				end: subscription.current_period_end,
			};
			if (alert.meter_id) {
				return {
					period,
					calendar: false,
					source: { meter: await meterOf(reads, alert.meter_id) },
				};
			}
			const price = await findOne("prices", [
				{ field: "id", value: item.price_id },
			]);
			if (!price) throw new Error(`Price ${item.price_id} not found`);
			return { period, calendar: false, source: { price, item } };
		}
		if (!alert.meter_id) {
			throw new Error(`Usage alert ${alert.id} has no meter or item`);
		}
		const meter = await meterOf(reads, alert.meter_id);
		const billed = await memo(reads.billing, alert.customer_id, () =>
			billedSubscriptionsByMeter(alert.customer_id, at),
		);
		const candidates = [...(billed.get(alert.meter_id) ?? [])].sort(
			(a, b) =>
				b.current_period_start.getTime() - a.current_period_start.getTime() ||
				b.id.localeCompare(a.id),
		);
		const live =
			candidates.find(
				(subscription) => subscription.current_period_start <= at,
			) ?? candidates[0];
		if (live) {
			return {
				period: {
					start: live.current_period_start,
					end: live.current_period_end,
				},
				calendar: false,
				source: { meter },
			};
		}
		const zone = await memo(reads.zones, alert.customer_id, async () => {
			const customer = await findOne("customers", [
				{ field: "id", value: alert.customer_id },
			]);
			return customer?.time_zone ?? "UTC";
		});
		return {
			period: calendarMonth(at, zone),
			calendar: true,
			source: { meter },
		};
	};

	const usageIn = (
		alert: DbUsageAlert,
		{ source }: AlertSource,
		period: Period,
		measured: Map<string, Promise<number>>,
	): Promise<number> => {
		const span = `${period.start.getTime()}:${period.end.getTime()}`;
		return "price" in source
			? memo(
					measured,
					`item:${source.item.id}:${source.price.id}:${span}`,
					() =>
						deps.reportedItemUsage(
							source.price,
							source.item,
							period.start,
							period.end,
						),
				)
			: memo(
					measured,
					`meter:${source.meter.id}:${alert.customer_id}:${span}`,
					() =>
						deps.measuredMeterUsage(
							source.meter,
							alert.customer_id,
							period.start,
							period.end,
						),
				);
	};

	const contributionOf = (
		{ source }: AlertSource,
		added: AddedUsage,
	): number | null => {
		if ("price" in source) {
			if (!("quantity" in added)) return 0;
			switch (source.price.usage_aggregation) {
				case "COUNT":
					return 1;
				case "SUM":
				case null:
					return added.quantity;
				default:
					return null;
			}
		}
		if (!("properties" in added)) return 0;
		const { aggregation, aggregation_property: property } = source.meter;
		if (aggregation === "COUNT") return 1;
		if (aggregation !== "SUM" || !property) return null;
		return deps.readMeterProperty(added.properties, property) ?? 0;
	};

	const evaluationOf = (
		alert: DbUsageAlert,
		usage: number,
		period: Period,
		{ calendar }: AlertSource,
		at: Date,
	): UsageAlertEvaluation => ({
		usage_alert: usageAlertResponse(alert),
		usage,
		period_start: unix(period.start),
		legacy_period_start: calendar
			? unix(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)))
			: unix(period.start),
		reached: effectiveThresholds(alert).filter(
			(threshold) => usage >= thresholdUnits(threshold, alert.usage_limit),
		),
		blocked:
			alert.stop_at_limit &&
			alert.usage_limit !== null &&
			usage >= alert.usage_limit,
	});

	const findAllAlerts = async (
		where: Parameters<typeof findMany<"usage_alerts">>[1],
		lock?: "update",
	): Promise<DbUsageAlert[]> => {
		const all: DbUsageAlert[] = [];
		for (let offset = 0; ; offset += ALERT_PAGE) {
			const page = await findMany("usage_alerts", where, {
				limit: ALERT_PAGE,
				offset,
				sortBy: { field: "id", direction: "asc" },
				lock,
			});
			all.push(...page);
			if (page.length < ALERT_PAGE) return all;
		}
	};

	const alertsFor = async (
		target: UsageAlertTarget,
		lock?: "update",
	): Promise<DbUsageAlert[]> => {
		if ("subscription_item_id" in target) {
			return findAllAlerts(
				[
					{
						field: "subscription_item_id",
						value: stripPrefix(target.subscription_item_id),
					},
				],
				lock,
			);
		}
		const meterIds =
			"meter_ids" in target
				? target.meter_ids
				: (
						await findMany("meters", [
							{ field: "event_name", value: target.event_name },
						])
					).map((meter) => meter.id);
		if (meterIds.length === 0) return [];
		return findAllAlerts(
			[
				{ field: "customer_id", value: stripPrefix(target.customer_id) },
				{ field: "meter_id", value: meterIds, operator: "in" },
			],
			lock,
		);
	};

	const guardUsageCaps = async (
		target: UsageAlertTarget,
		at: Date,
		added: AddedUsage,
	): Promise<() => Promise<UsageAlertEvaluation[]>> => {
		const locked: {
			alert: DbUsageAlert;
			source: AlertSource;
			period: Period;
			contribution: number | null;
			before: number | null;
		}[] = [];
		const reads = alertReads(at);
		const measuredBefore = new Map<string, Promise<number>>();
		for (const alert of await alertsFor(target, "update")) {
			const source = await sourceOf(alert, reads);
			if (!source) continue;
			const period = usagePeriod(source, at);
			const contribution = contributionOf(source, added);
			locked.push({
				alert,
				source,
				period,
				contribution,
				before:
					alert.stop_at_limit && contribution === null
						? await usageIn(alert, source, period, measuredBefore)
						: null,
			});
		}
		return async () => {
			const evaluations: UsageAlertEvaluation[] = [];
			const measuredAfter = new Map<string, Promise<number>>();
			for (const { alert, source, period, contribution, before } of locked) {
				const usage = await usageIn(alert, source, period, measuredAfter);
				if (
					alert.stop_at_limit &&
					alert.usage_limit !== null &&
					usage > alert.usage_limit &&
					(before === null || usage > before)
				) {
					throw usageLimitReachedError(
						alert,
						before ?? usage - (contribution ?? 0),
					);
				}
				evaluations.push(evaluationOf(alert, usage, period, source, at));
			}
			return evaluations;
		};
	};

	const measureAlert = async (
		alert: DbUsageAlert,
		reads: AlertReads,
		measured: Map<string, Promise<number>>,
	): Promise<{
		usage: number;
		period: Period;
		source: AlertSource;
		at: Date;
	} | null> => {
		const source = await sourceOf(alert, reads);
		if (!source) return null;
		const period = usagePeriod(source, reads.at);
		return {
			usage: await usageIn(alert, source, period, measured),
			period,
			source,
			at: reads.at,
		};
	};

	const findAlert = (alertId: string) =>
		findOne("usage_alerts", [{ field: "id", value: stripPrefix(alertId) }]);

	const methods: Pick<InternalAdapter, UsageAlertMethodKeys> = {
		createUsageAlert: async (input) => {
			let customerId: string;
			let meterId: string | null = null;
			let subscriptionItemId: string | null = null;
			if (input.subscription_item_id) {
				const item = await findOne("subscription_items", [
					{ field: "id", value: stripPrefix(input.subscription_item_id) },
				]);
				const subscription = item
					? await findOne("subscriptions", [
							{ field: "id", value: item.subscription_id },
						])
					: null;
				if (!item || !subscription) {
					throw new ApiError(
						`Subscription item ${input.subscription_item_id} not found`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}
				const price = await findOne("prices", [
					{ field: "id", value: item.price_id },
				]);
				meterId = item.meter_id ?? price?.meter_id ?? null;
				const reported =
					!!price?.usage_aggregation &&
					(price.model === "TIERED" || price.model === "VOLUME");
				if (!meterId && !reported) {
					throw new ApiError(
						`Subscription item ${input.subscription_item_id} has no meter and takes no usage records`,
						"USAGE_ALERT_ITEM_NOT_METERED",
						400,
						{ param: "subscription_item_id" },
					);
				}
				customerId = subscription.customer_id;
				subscriptionItemId = item.id;
			} else {
				const customer = await findOne("customers", [
					{ field: "id", value: stripPrefix(input.customer_id ?? "") },
					{ field: "deleted", value: false },
				]);
				if (!customer) {
					throw new ApiError(
						`Customer ${input.customer_id} not found`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}
				customerId = customer.id;
				const meter = await findOne("meters", [
					{ field: "id", value: stripPrefix(input.meter_id ?? "") },
				]);
				if (!meter) {
					throw new ApiError(
						`Meter ${input.meter_id} not found`,
						"METER_NOT_FOUND",
						404,
					);
				}
				meterId = meter.id;
			}
			const created = await create("usage_alerts", {
				customer_id: customerId,
				meter_id: meterId,
				subscription_item_id: subscriptionItemId,
				usage_limit: input.limit ?? null,
				thresholds: input.thresholds,
				channels: [...new Set(input.channels)],
				stop_at_limit: input.stop_at_limit,
				metadata: input.metadata ?? {},
				updated_at: now(),
			});
			return usageAlertResponse(created);
		},

		findUsageAlertById: async (alertId) => {
			const row = await findAlert(alertId);
			return row ? usageAlertResponse(row) : null;
		},

		updateUsageAlert: async (alertId, input) => {
			const row = await findAlert(alertId);
			if (!row) return null;
			const limit = input.limit === undefined ? row.usage_limit : input.limit;
			// SAFETY: thresholds are written only from usageAlertCreateSchema or usageAlertUpdateSchema output.
			const thresholds =
				input.thresholds ?? (row.thresholds as UsageAlertThreshold[]);
			const stopAtLimit = input.stop_at_limit ?? row.stop_at_limit;
			const [issue] = usageAlertLimitRuleIssues({
				limit,
				thresholds,
				stop_at_limit: stopAtLimit,
			});
			if (issue) {
				throw new ApiError(issue.message, "VALIDATION_ERROR", 400, {
					param: issue.path,
					location: "body",
					errors: [
						{ param: issue.path, location: "body", message: issue.message },
					],
				});
			}
			const updated = await update(
				"usage_alerts",
				[{ field: "id", value: row.id }],
				{
					usage_limit: limit,
					thresholds,
					channels: input.channels
						? [...new Set(input.channels)]
						: row.channels,
					stop_at_limit: stopAtLimit,
					metadata: input.metadata ?? row.metadata ?? {},
					updated_at: now(),
				},
			);
			return updated ? usageAlertResponse(updated) : null;
		},

		listUsageAlerts: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];
			if (where?.customer_id) {
				filters.push({
					field: "customer_id",
					value: stripPrefix(where.customer_id),
				});
			}
			if (where?.meter_id) {
				filters.push({ field: "meter_id", value: stripPrefix(where.meter_id) });
			}
			if (where?.subscription_item_id) {
				filters.push({
					field: "subscription_item_id",
					value: stripPrefix(where.subscription_item_id),
				});
			}
			const { rows, hasMore } = await cursorPage("usage_alerts", filters, {
				limit,
				startingAfter,
				endingBefore,
			});
			return {
				object: "list",
				data: rows.map(usageAlertResponse),
				has_more: hasMore,
			};
		},

		deleteUsageAlert: async (alertId) => {
			const row = await findAlert(alertId);
			if (!row) return null;
			await remove("usage_alerts", [{ field: "id", value: row.id }]);
			return {
				id: addPrefix("usage_alerts", row.id),
				object: "usage_alert",
				deleted: true,
			};
		},

		evaluateUsageAlerts: async (target, measured = []) => {
			const known = new Map(
				measured.map((evaluation) => [evaluation.usage_alert.id, evaluation]),
			);
			const evaluations: UsageAlertEvaluation[] = [];
			const reads = alertReads(now());
			const usage = new Map<string, Promise<number>>();
			for (const alert of await alertsFor(target, "update")) {
				const reused = known.get(addPrefix("usage_alerts", alert.id));
				if (reused) {
					evaluations.push(reused);
					continue;
				}
				const measurement = await measureAlert(alert, reads, usage);
				if (!measurement) continue;
				evaluations.push(
					evaluationOf(
						alert,
						measurement.usage,
						measurement.period,
						measurement.source,
						measurement.at,
					),
				);
			}
			return evaluations;
		},

		findUsageLimits: async (customerId) => {
			const alerts = (
				await findAllAlerts([
					{ field: "customer_id", value: stripPrefix(customerId) },
				])
			).filter((alert) => alert.usage_limit !== null);
			const meterIds = [
				...new Set(alerts.flatMap((alert) => alert.meter_id ?? [])),
			];
			const slugById = new Map(
				(meterIds.length > 0
					? await findMany("meters", [
							{ field: "id", value: meterIds, operator: "in" },
						])
					: []
				).map((meter) => [meter.id, meter.slug]),
			);
			const limits: CustomerStateUsageLimit[] = [];
			const reads = alertReads(now());
			const measured = new Map<string, Promise<number>>();
			for (const alert of alerts) {
				const limit = alert.usage_limit ?? 0;
				const measurement = await measureAlert(alert, reads, measured);
				if (!measurement) continue;
				const { usage, period } = measurement;
				limits.push({
					usage_alert_id: addPrefix("usage_alerts", alert.id),
					meter_id: alert.meter_id ? addPrefix("meters", alert.meter_id) : null,
					meter_slug: alert.meter_id
						? (slugById.get(alert.meter_id) ?? null)
						: null,
					subscription_item_id: alert.subscription_item_id
						? addPrefix("subscription_items", alert.subscription_item_id)
						: null,
					limit,
					usage,
					period_start: unix(period.start),
					blocked: alert.stop_at_limit && usage >= limit,
				});
			}
			return limits;
		},

		hasUsageCap: async (target) =>
			(await alertsFor(target)).some((alert) => alert.stop_at_limit),
	};

	return { methods, guardUsageCaps };
};
