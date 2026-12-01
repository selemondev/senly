import { ApiError } from "@senly/errors";
import { parseCurrency, SubscriptionStatus } from "@senly/shared";

import { DUE_RENEWAL_PAGE } from "@/core/db/adapters/internal/adapter-constants";
import type {
	DueRenewal,
	MeterLineWindow,
} from "@/core/db/adapters/internal/adapter-types";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import { createLiveMeterCredits } from "@/core/db/adapters/internal/live-meter-credits";
import { createUsageAlertMethods } from "@/core/db/adapters/internal/usage-alerts";
import {
	aggregateUsageRecords,
	carriesLastEverReading,
	exactUsageAmount,
	meteredLineAmount,
} from "@/core/db/adapters/internal/usage-math";
import { addPrefix } from "@/core/db/utils";
import { measureMeterUsage, readMeterProperty } from "@/core/metering/rollups";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import { RENEWING_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/billing-period";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbMeter,
	DbPrice,
	DbPriceTier,
	DbSubscription,
	DbSubscriptionItem,
	DbUsageRecord,
} from "@/core/types/db/schema/db";

export const createUsageHelpers = (ctx: BaseHelpers) => {
	const {
		adapter,
		create,
		finalizationGraceMs,
		findMany,
		findOne,
		pricesById,
		remove,
		update,
	} = ctx;

	const measuredMeterUsage = async (
		meter: DbMeter,
		customerId: string,
		periodStart: Date,
		periodEnd: Date,
		billedElsewhere: MeterLineWindow[] = [],
	): Promise<number> => {
		if (periodEnd <= periodStart) {
			throw new Error("Meter usage period_end must be after period_start");
		}
		return measureMeterUsage(
			{ findMany },
			meter,
			customerId,
			periodStart,
			periodEnd,
			billedElsewhere,
		);
	};

	const invoicedItemForUsage = async (
		customerId: string,
		timestamp: Date,
		meterIds: ReadonlySet<string>,
	): Promise<DbSubscriptionItem | undefined> => {
		const closedSubscriptions = (
			await findMany(
				"subscriptions",
				[{ field: "customer_id", value: customerId }],
				{ limit: 1000, lock: "share" },
			)
		).filter((subscription) => timestamp < openUsageBoundary(subscription));
		if (closedSubscriptions.length === 0 || meterIds.size === 0) {
			return undefined;
		}
		const items = (
			await findMany(
				"subscription_items",
				[
					{
						field: "subscription_id",
						value: closedSubscriptions.map((subscription) => subscription.id),
						operator: "in",
					},
				],
				{ limit: 1000 },
			)
		).filter((item) => item.ended_at === null || timestamp < item.ended_at);
		const priceMeterIds = new Map(
			[...(await pricesById(items.map((item) => item.price_id)))].map(
				([id, price]) => [id, price.meter_id],
			),
		);
		const subscriptionsById = new Map(
			closedSubscriptions.map((subscription) => [
				subscription.id,
				subscription,
			]),
		);
		const checkedSubscriptionIds = new Set<string>();
		for (const item of items) {
			const meterId = item.meter_id ?? priceMeterIds.get(item.price_id);
			if (!meterId || !meterIds.has(meterId)) continue;
			const subscription = subscriptionsById.get(item.subscription_id);
			if (!subscription || checkedSubscriptionIds.has(subscription.id)) {
				continue;
			}
			checkedSubscriptionIds.add(subscription.id);
			const knownStarts = [
				subscription.trial_start,
				subscription.billing_cycle_anchor,
			].filter((start): start is Date => start !== null);
			if (knownStarts.some((start) => start <= timestamp)) return item;
			const [first] = await findMany(
				"invoices",
				[
					{ field: "subscription_id", value: subscription.id },
					{ field: "period_start", value: null, operator: "ne" },
				],
				{ limit: 1, sortBy: { field: "period_start", direction: "asc" } },
			);
			const firstStart =
				first?.period_start ??
				(knownStarts.length === 0 ? subscription.current_period_start : null);
			if (firstStart && firstStart <= timestamp) return item;
		}
		return undefined;
	};

	const findAllUsageRecords = async (
		filters: Where[],
	): Promise<DbUsageRecord[]> => {
		const records: DbUsageRecord[] = [];
		const pageSize = 1000;
		const notCanceled: Where[] = [
			...filters,
			{ field: "canceled_at", value: null },
		];
		let lastId: string | undefined;
		for (;;) {
			const page = await findMany(
				"usage_records",
				lastId
					? [...notCanceled, { field: "id", value: lastId, operator: "gt" }]
					: notCanceled,
				{ limit: pageSize, sortBy: { field: "id", direction: "asc" } },
			);
			records.push(...page);
			lastId = page[page.length - 1]?.id;
			if (page.length < pageSize || !lastId) return records;
		}
	};

	const subscriptionsBillingUsage = async (
		subscriptions: readonly DbSubscription[],
	): Promise<Set<string>> => {
		if (finalizationGraceMs === 0 || subscriptions.length === 0) {
			return new Set();
		}
		const periodStarts = new Map(
			subscriptions.map((subscription) => [
				subscription.id,
				subscription.current_period_start,
			]),
		);
		const items: DbSubscriptionItem[] = [];
		let lastId: string | undefined;
		for (;;) {
			const page = await findMany(
				"subscription_items",
				[
					{
						field: "subscription_id",
						value: [...periodStarts.keys()],
						operator: "in",
					},
					...(lastId
						? [{ field: "id", value: lastId, operator: "gt" as const }]
						: []),
				],
				{ limit: 1000, sortBy: { field: "id", direction: "asc" } },
			);
			for (const item of page) {
				const start = periodStarts.get(item.subscription_id);
				if (start && (!item.ended_at || item.ended_at > start)) {
					items.push(item);
				}
			}
			lastId = page[page.length - 1]?.id;
			if (page.length < 1000 || !lastId) break;
		}
		const prices = await pricesById(items.map((item) => item.price_id));
		return new Set(
			items.flatMap((item) => {
				const price = prices.get(item.price_id);
				return price?.type === "METERED" ||
					price?.model === "TIERED" ||
					price?.model === "VOLUME"
					? [item.subscription_id]
					: [];
			}),
		);
	};

	const renewalDueAt = (
		subscription: DbSubscription,
		billingUsage: ReadonlySet<string>,
	): Date => {
		if (subscription.final_invoice_due_at) {
			return subscription.final_invoice_due_at;
		}
		return billingUsage.has(subscription.id) &&
			!subscription.cancel_at_period_end
			? new Date(
					subscription.current_period_end.getTime() + finalizationGraceMs,
				)
			: subscription.current_period_end;
	};

	const billedUsageEnd = (subscription: DbSubscription): Date | null => {
		const { ended_at: endedAt, canceled_at: canceledAt } = subscription;
		if (!endedAt) return null;
		return canceledAt && canceledAt > endedAt ? canceledAt : endedAt;
	};

	const openUsageBoundary = (subscription: DbSubscription): Date =>
		subscription.usage_period_start && subscription.usage_invoice_due_at
			? subscription.usage_period_start
			: subscription.final_invoice_due_at
				? subscription.current_period_start
				: (billedUsageEnd(subscription) ?? subscription.current_period_start);

	const scanDueRenewals = async (
		scope: Where[],
		notAfter: Date,
		enough: (due: DueRenewal[], lastPeriodEnd: Date) => boolean,
	): Promise<DueRenewal[]> => {
		const due: DueRenewal[] = (
			await findMany(
				"subscriptions",
				[
					...scope,
					{ field: "status", value: SubscriptionStatus.CANCELED },
					{ field: "final_invoice_due_at", value: notAfter, operator: "lte" },
				],
				{
					limit: DUE_RENEWAL_PAGE,
					sortBy: { field: "final_invoice_due_at", direction: "asc" },
				},
			)
		).flatMap((row) =>
			row.final_invoice_due_at
				? [
						{
							row,
							id: row.id,
							at: row.final_invoice_due_at,
							periodEnd: row.current_period_end,
						},
					]
				: [],
		);
		for (const row of await findMany(
			"subscriptions",
			[
				...scope,
				{ field: "usage_invoice_due_at", value: notAfter, operator: "lte" },
			],
			{
				limit: DUE_RENEWAL_PAGE,
				sortBy: { field: "usage_invoice_due_at", direction: "asc" },
			},
		)) {
			if (row.usage_invoice_due_at && row.usage_period_end) {
				due.push({
					row,
					id: row.id,
					at: row.usage_invoice_due_at,
					periodEnd: row.usage_period_end,
				});
			}
		}
		for (let offset = 0; ; offset += DUE_RENEWAL_PAGE) {
			const page = await findMany(
				"subscriptions",
				[
					...scope,
					{
						field: "status",
						value: RENEWING_SUBSCRIPTION_STATUSES,
						operator: "in",
					},
					{ field: "current_period_end", value: notAfter, operator: "lte" },
				],
				{
					limit: DUE_RENEWAL_PAGE,
					offset,
					sortBy: { field: "current_period_end", direction: "asc" },
				},
			);
			const billingUsage = await subscriptionsBillingUsage(page);
			for (const row of page) {
				const at = renewalDueAt(row, billingUsage);
				if (at <= notAfter) {
					due.push({ row, id: row.id, at, periodEnd: row.current_period_end });
				}
			}
			const last = page[page.length - 1];
			if (
				!last ||
				page.length < DUE_RENEWAL_PAGE ||
				enough(due, last.current_period_end)
			) {
				return due;
			}
		}
	};

	const latestReadingHolders = async (
		periodItems: DbSubscriptionItem[],
		periodEnd: Date,
	): Promise<Map<string, { item: DbSubscriptionItem; end: Date }>> => {
		const itemPrices = await pricesById(
			periodItems.map((item) => item.price_id),
		);
		const holders = new Map<string, { item: DbSubscriptionItem; end: Date }>();
		for (const item of periodItems) {
			if (!carriesLastEverReading(itemPrices.get(item.price_id))) continue;
			const lineage = item.copied_from_item_id ?? item.id;
			const end =
				item.ended_at && item.ended_at < periodEnd ? item.ended_at : periodEnd;
			const held = holders.get(lineage);
			const later =
				!held ||
				end > held.end ||
				(end.getTime() === held.end.getTime() &&
					(item.id === lineage ||
						(held.item.id !== lineage &&
							(item.created_at > held.item.created_at ||
								(item.created_at.getTime() === held.item.created_at.getTime() &&
									item.id > held.item.id)))));
			if (later) holders.set(lineage, { item, end });
		}
		return holders;
	};

	const reportedPriceUsage = async (
		price: DbPrice,
		subscriptionId: string,
		periodItems: DbSubscriptionItem[],
		periodStart: Date,
		periodEnd: Date,
	): Promise<{ usage: number; readings: number }> => {
		const inRecordedOrder = (records: DbUsageRecord[]) =>
			records.sort(
				(left, right) =>
					left.recorded_at.getTime() - right.recorded_at.getTime() ||
					left.id.localeCompare(right.id),
			);
		const aggregated = (records: DbUsageRecord[]) => ({
			usage: aggregateUsageRecords(
				price.usage_aggregation,
				inRecordedOrder(records),
			),
			readings: records.length,
		});
		if (price.usage_aggregation !== "LAST_EVER") {
			return aggregated(
				await findAllUsageRecords([
					{ field: "subscription_id", value: subscriptionId },
					{ field: "price_id", value: price.id },
					{ field: "recorded_at", value: periodStart, operator: "gte" },
					{ field: "recorded_at", value: periodEnd, operator: "lt" },
				]),
			);
		}
		const readingEnds = new Map<string, Date>();
		for (const [lineage, holder] of await latestReadingHolders(
			periodItems,
			periodEnd,
		)) {
			if (holder.item.price_id === price.id) {
				readingEnds.set(lineage, holder.end);
			}
		}
		if (readingEnds.size === 0) return { usage: 0, readings: 0 };
		const lineageRecords = await findAllUsageRecords([
			{
				field: "subscription_item_id",
				value: [...readingEnds.keys()],
				operator: "in",
			},
			{ field: "recorded_at", value: periodEnd, operator: "lt" },
		]);
		const recordPrices = await pricesById(
			lineageRecords.map((record) => record.price_id),
		);
		const readings = lineageRecords.filter((record) => {
			const readingEnd = readingEnds.get(record.subscription_item_id);
			return (
				!!readingEnd &&
				record.recorded_at < readingEnd &&
				carriesLastEverReading(recordPrices.get(record.price_id))
			);
		});
		return aggregated(readings);
	};

	const usageAlerts = createUsageAlertMethods({
		ops: { create, findOne, findMany, update, remove },
		measuredMeterUsage,
		reportedItemUsage: async (price, item, periodStart, periodEnd) =>
			(
				await reportedPriceUsage(
					price,
					item.subscription_id,
					[item],
					periodStart,
					periodEnd,
				)
			).usage,
		readMeterProperty,
		openUsageBoundary,
	});

	const liveMeterCredits = createLiveMeterCredits({
		ops: { findMany },
		measuredMeterUsage,
		openUsageBoundary,
	});

	const licensedLineAmount = async (
		price: DbPrice,
		quantity: number,
		currency?: string,
	): Promise<{ quantity: number; unitAmount: number; amount: number }> => {
		const targetCurrency = currency ?? price.currency;
		const resolved = await findPriceAmountIn(adapter, price.id, targetCurrency);
		if (!resolved) {
			throw new ApiError(
				`Price '${addPrefix("prices", price.id)}' has no amount configured for currency ${targetCurrency}`,
				"CURRENCY_MISMATCH",
				400,
				{ currency: targetCurrency },
			);
		}
		const resolvedCurrency = parseCurrency(targetCurrency);
		if (resolved.kind === "tiered") {
			const tiers: DbPriceTier[] = resolved.tiers.map((tier) => ({
				id: tier.id,
				price_id: price.id,
				up_to: tier.up_to,
				unit_amount: tier.unit_amount,
				flat_amount: tier.flat_amount,
				currency: resolvedCurrency,
			}));
			return meteredLineAmount(price, quantity, tiers);
		}
		const resolvedPrice: DbPrice = {
			...price,
			unit_amount: resolved.unit_amount,
			currency: resolvedCurrency,
		};
		if (price.model === "PACKAGE") {
			return meteredLineAmount(resolvedPrice, quantity, []);
		}
		return {
			quantity,
			unitAmount: resolved.unit_amount,
			amount: exactUsageAmount(
				resolved.unit_amount * quantity,
				`Price ${price.id} line amount`,
			),
		};
	};

	const validatePriceUsage = async (
		type: string,
		meterId: string | null | undefined,
		aggregation: string | null | undefined,
		param = "usage_aggregation",
	): Promise<void> => {
		if (type !== "METERED") {
			if (aggregation === "UNIQUE_COUNT") {
				throw new ApiError(
					`${param} UNIQUE_COUNT needs a meter, and a ${type} price is billed from usage records`,
					"USAGE_AGGREGATION_NEEDS_METER",
					400,
					{ param },
				);
			}
			return;
		}
		if (!meterId) throw new Error("METERED prices require meter_id");
		const meter = await findOne("meters", [{ field: "id", value: meterId }]);

		if (!meter) throw new Error(`Meter ${meterId} not found`);
		if (!meter.active) throw new Error(`Meter ${meterId} is inactive`);
		if (aggregation && meter.aggregation !== aggregation) {
			throw new Error(
				`Price usage_aggregation ${aggregation} does not match meter aggregation ${meter.aggregation}`,
			);
		}
	};

	return {
		billedUsageEnd,
		invoicedItemForUsage,
		licensedLineAmount,
		liveMeterCredits,
		measuredMeterUsage,
		openUsageBoundary,
		renewalDueAt,
		reportedPriceUsage,
		scanDueRenewals,
		subscriptionsBillingUsage,
		usageAlerts,
		validatePriceUsage,
	};
};

export type UsageHelpers = ReturnType<typeof createUsageHelpers>;
