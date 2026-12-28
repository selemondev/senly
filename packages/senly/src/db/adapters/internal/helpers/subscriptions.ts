import { ApiError } from "@senly/errors";
import { InvoiceStatus, SubscriptionStatus } from "@senly/shared";

import { now } from "@/core/context/clock";
import { SUBSCRIPTION_ITEM_PAGE } from "@/core/db/adapters/internal/adapter-constants";
import type { MeterLineWindow } from "@/core/db/adapters/internal/adapter-types";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import { findAllInvoiceLines } from "@/core/db/adapters/internal/responses/billing";
import { storedDunning } from "@/core/db/adapters/internal/responses/catalog";
import { addPrefix } from "@/core/db/utils";
import { ENDED_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/lifecycle";
import { type DunningOverride } from "@/core/subscriptions/retry-policy";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbCheckoutSessionLineItem,
	DbInvoice,
	DbPrice,
	DbSubscription,
	DbSubscriptionItem,
} from "@/core/types/db/schema/db";

export const createSubscriptionsHelpers = (ctx: BaseHelpers) => {
	const {
		INVOICE_LINE_BATCH,
		findAll,
		findMany,
		findOne,
		options,
		pricesById,
		remove,
		removeMany,
		update,
	} = ctx;

	const withoutPausedSubscriptions = async (
		invoices: readonly DbInvoice[],
	): Promise<readonly DbInvoice[]> => {
		const subscriptionIds = [
			...new Set(
				invoices.flatMap((invoice) =>
					invoice.subscription_id ? [invoice.subscription_id] : [],
				),
			),
		];
		if (subscriptionIds.length === 0) return invoices;
		const paused = new Set(
			(
				await findAll("subscriptions", [
					{ field: "id", value: subscriptionIds, operator: "in" },
					{ field: "status", value: SubscriptionStatus.PAUSED },
				])
			).map((subscription) => subscription.id),
		);
		return invoices.filter(
			(invoice) =>
				!invoice.subscription_id || !paused.has(invoice.subscription_id),
		);
	};

	const subscriptionsDunning = async (
		subscriptions: ReadonlyArray<DbSubscription>,
	): Promise<Map<string, DunningOverride | null>> => {
		const dunningOf = new Map<string, DunningOverride | null>();
		const inheriting: string[] = [];
		for (const subscription of subscriptions) {
			if (subscription.dunning) {
				dunningOf.set(subscription.id, storedDunning(subscription.dunning));
			} else {
				dunningOf.set(subscription.id, null);
				inheriting.push(subscription.id);
			}
		}
		if (inheriting.length === 0) return dunningOf;
		const items = [
			...(await findAll("subscription_items", [
				{ field: "subscription_id", value: inheriting, operator: "in" },
			])),
		].sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
		if (items.length === 0) return dunningOf;
		const prices = await pricesById(items.map((item) => item.price_id));
		const productIds = [
			...new Set([...prices.values()].map((price) => price.product_id)),
		];
		if (productIds.length === 0) return dunningOf;
		const products = new Map(
			(
				await findMany(
					"products",
					[{ field: "id", value: productIds, operator: "in" }],
					{ limit: productIds.length },
				)
			).map((product) => [product.id, product]),
		);
		const resolved = new Set<string>();
		for (const item of items) {
			if (resolved.has(item.subscription_id)) continue;
			const productId = prices.get(item.price_id)?.product_id;
			const product = productId ? products.get(productId) : undefined;
			if (product?.dunning) {
				dunningOf.set(item.subscription_id, storedDunning(product.dunning));
				resolved.add(item.subscription_id);
			}
		}
		return dunningOf;
	};

	const subscriptionDunning = async (
		subscriptionId: string,
		ownDunning: DbSubscription["dunning"],
	): Promise<DunningOverride | null> =>
		(
			await subscriptionsDunning([{ id: subscriptionId, dunning: ownDunning }])
		).get(subscriptionId) ?? null;

	const anyDunningOverride = async (): Promise<boolean> =>
		(
			await Promise.all([
				findOne("subscriptions", [
					{ field: "dunning", value: null, operator: "ne" },
				]),
				findOne("products", [
					{ field: "dunning", value: null, operator: "ne" },
				]),
			])
		).some((row) => row !== null);

	const findCheckoutLineItems = async (sessionIds: string[]) => {
		const items: DbCheckoutSessionLineItem[] = [];
		for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
			const batch = await findMany(
				"checkout_session_line_items",
				[{ field: "session_id", operator: "in", value: sessionIds }],
				{
					limit: INVOICE_LINE_BATCH,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			items.push(...batch);
			if (batch.length < INVOICE_LINE_BATCH) return items;
		}
	};

	const findLiveSubscriptionWithItems = async (
		itemFilter: Where[],
	): Promise<DbSubscription | null> => {
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const items = await findMany("subscription_items", itemFilter, {
				limit: SUBSCRIPTION_ITEM_PAGE,
				offset,
				sortBy: { field: "id", direction: "asc" },
			});
			if (items.length === 0) return null;
			const [live] = await findMany(
				"subscriptions",
				[
					{
						field: "id",
						value: [...new Set(items.map((item) => item.subscription_id))],
						operator: "in",
					},
					{
						field: "status",
						value: ENDED_SUBSCRIPTION_STATUSES,
						operator: "not_in",
					},
				],
				{ limit: 1 },
			);
			if (live) return live;
			if (items.length < SUBSCRIPTION_ITEM_PAGE) return null;
		}
	};

	const findSubscriptionBillingEndedItems = async (
		itemFilter: Where[],
	): Promise<DbSubscription | null> => {
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const items = await findMany(
				"subscription_items",
				[...itemFilter, { field: "ended_at", value: null, operator: "ne" }],
				{
					limit: SUBSCRIPTION_ITEM_PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			if (items.length === 0) return null;
			const subscriptions = new Map(
				(
					await findAll("subscriptions", [
						{
							field: "id",
							value: [...new Set(items.map((item) => item.subscription_id))],
							operator: "in",
						},
						{
							field: "status",
							value: ENDED_SUBSCRIPTION_STATUSES,
							operator: "not_in",
						},
					])
				).map((subscription) => [subscription.id, subscription]),
			);
			const itemPrices = await pricesById(items.map((item) => item.price_id));
			for (const item of items) {
				const subscription = subscriptions.get(item.subscription_id);
				if (
					!subscription ||
					!item.ended_at ||
					(subscription.current_period_start &&
						item.ended_at <= subscription.current_period_start)
				) {
					continue;
				}
				const billsNothing =
					!item.meter_id &&
					!item.copied_from_item_id &&
					itemPrices.get(item.price_id)?.type !== "METERED" &&
					!(await findOne("usage_records", [
						{ field: "subscription_item_id", value: item.id },
					]));
				if (!billsNothing) return subscription;
			}
			if (items.length < SUBSCRIPTION_ITEM_PAGE) return null;
		}
	};

	const meterWindowsOfOtherSubscriptions = async (
		subscription: DbSubscription,
		meterIds: string[],
		period: { start: Date; end: Date },
	): Promise<MeterLineWindow[]> => {
		const windows: MeterLineWindow[] = [];
		if (options.allowSharedMeterSubscriptions || meterIds.length === 0) {
			return windows;
		}
		const addWindow = (
			meterId: string | null | undefined,
			subscriptionId: string | null,
			start: Date | null,
			end: Date | null,
		) => {
			if (!meterId || !meterIds.includes(meterId) || !subscriptionId) return;
			if (!start || !end || end <= start) return;
			if (end <= period.start || start >= period.end) return;
			windows.push({ meterId, subscriptionId, start, end });
		};
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const subscriptions = await findMany(
				"subscriptions",
				[
					{ field: "customer_id", value: subscription.customer_id },
					{
						field: "status",
						value: [SubscriptionStatus.INCOMPLETE_EXPIRED],
						operator: "not_in",
					},
				],
				{
					limit: SUBSCRIPTION_ITEM_PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			const others = subscriptions.filter(
				(other) => other.id !== subscription.id,
			);
			if (others.length > 0) {
				const invoices = await findAll("invoices", [
					{
						field: "subscription_id",
						value: others.map((other) => other.id),
						operator: "in",
					},
					{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
					{ field: "period_end", value: period.start, operator: "gt" },
				]);
				if (invoices.length > 0) {
					const invoiceSubscriptions = new Map(
						invoices.map((invoice) => [invoice.id, invoice.subscription_id]),
					);
					const lines = await findAllInvoiceLines(findMany, [
						{
							field: "invoice_id",
							value: [...invoiceSubscriptions.keys()],
							operator: "in",
						},
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "period_end", value: period.start, operator: "gt" },
						{ field: "period_start", value: period.end, operator: "lt" },
					]);
					for (const line of lines) {
						addWindow(
							line.meter_id,
							invoiceSubscriptions.get(line.invoice_id) ?? null,
							line.period_start,
							line.period_end,
						);
					}
				}
				const billing = others.filter(
					(other) =>
						other.status !== SubscriptionStatus.CANCELED &&
						other.status !== SubscriptionStatus.TRIALING,
				);
				if (billing.length > 0) {
					const billingIds = billing.map((other) => other.id);
					const live = await findAll("subscription_items", [
						{ field: "subscription_id", value: billingIds, operator: "in" },
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "ended_at", value: null },
					]);
					const ended = await findAll("subscription_items", [
						{ field: "subscription_id", value: billingIds, operator: "in" },
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "ended_at", value: period.start, operator: "gt" },
					]);
					const liveKeys = new Set(
						live.map((item) => `${item.subscription_id}:${item.meter_id}`),
					);
					const latestEnded = new Map<string, Date>();
					for (const item of ended) {
						const key = `${item.subscription_id}:${item.meter_id}`;
						const latest = latestEnded.get(key);
						if (item.ended_at && (!latest || item.ended_at > latest)) {
							latestEnded.set(key, item.ended_at);
						}
					}
					for (const other of billing) {
						for (const meterId of meterIds) {
							const key = `${other.id}:${meterId}`;
							const endedAt = latestEnded.get(key);
							if (liveKeys.has(key)) {
								addWindow(
									meterId,
									other.id,
									other.current_period_start,
									other.current_period_end,
								);
							} else if (endedAt && endedAt > other.current_period_start) {
								addWindow(
									meterId,
									other.id,
									other.current_period_start,
									endedAt,
								);
							}
						}
					}
				}
			}
			if (subscriptions.length < SUBSCRIPTION_ITEM_PAGE) return windows;
		}
	};

	const endOrRemoveSubscriptionItem = async (
		item: DbSubscriptionItem,
		endedAt: Date,
	): Promise<void> => {
		const price = item.meter_id
			? null
			: await findOne("prices", [{ field: "id", value: item.price_id }]);
		const billsUsage =
			!!item.meter_id ||
			price?.type === "METERED" ||
			!!(await findOne("usage_records", [
				{ field: "subscription_item_id", value: item.id },
			])) ||
			!!(await findOne("subscription_items", [
				{ field: "copied_from_item_id", value: item.id },
			]));
		if (!billsUsage) {
			await remove("subscription_items", [{ field: "id", value: item.id }]);
			return;
		}
		await update("subscription_items", [{ field: "id", value: item.id }], {
			ended_at: endedAt,
		});
		await removeMany("subscription_seats", [
			{ field: "subscription_item_id", value: item.id },
		]);
	};

	const refuseInactiveMeters = async (meterIds: string[]): Promise<void> => {
		if (meterIds.length === 0) return;
		const meters = await findMany(
			"meters",
			[{ field: "id", value: meterIds, operator: "in" }],
			{
				limit: meterIds.length,
				lock: "share",
				sortBy: { field: "id", direction: "asc" },
			},
		);
		const inactive = meters.find((meter) => !meter.active);
		if (inactive) {
			const meter = addPrefix("meters", inactive.id);
			throw new ApiError(
				`Meter ${meter} is inactive, so a subscription cannot bill it`,
				"METER_INACTIVE",
				409,
				{ meter_id: meter },
			);
		}
	};

	const refuseIncompleteTierSets = async (
		prices: readonly DbPrice[],
	): Promise<void> => {
		const tieredPriceIds = [
			...new Set(
				prices.flatMap((price) =>
					price.model === "TIERED" || price.model === "VOLUME"
						? [price.id]
						: [],
				),
			),
		].sort();
		if (tieredPriceIds.length === 0) return;
		await findMany(
			"prices",
			[{ field: "id", value: tieredPriceIds, operator: "in" }],
			{
				limit: tieredPriceIds.length,
				lock: "share",
				sortBy: { field: "id", direction: "asc" },
			},
		);
		const finalTiers = await findMany(
			"price_tiers",
			[
				{ field: "price_id", value: tieredPriceIds, operator: "in" },
				{ field: "up_to", value: null },
			],
			{ limit: tieredPriceIds.length },
		);
		const complete = new Set(finalTiers.map((tier) => tier.price_id));
		const incomplete = tieredPriceIds.find((id) => !complete.has(id));
		if (incomplete) {
			const price = addPrefix("prices", incomplete);
			throw new ApiError(
				`Price ${price} has no complete tier set, so a subscription cannot bill it`,
				"PRICE_TIERS_INCOMPLETE",
				409,
				{ price_id: price },
			);
		}
	};

	const refuseSharedMeterSubscription = async (
		customerId: string,
		subscriptionId: string | null,
		meterIds: string[],
		placedMeterIds: string[],
	): Promise<void> => {
		await refuseInactiveMeters(placedMeterIds);
		if (options.allowSharedMeterSubscriptions || meterIds.length === 0) return;
		await findMany("customers", [{ field: "id", value: customerId }], {
			limit: 1,
			lock: "update",
		});
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const subscriptions = await findMany(
				"subscriptions",
				[
					{ field: "customer_id", value: customerId },
					{
						field: "status",
						value: ENDED_SUBSCRIPTION_STATUSES,
						operator: "not_in",
					},
				],
				{
					limit: SUBSCRIPTION_ITEM_PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			const others = subscriptions.filter(
				(subscription) => subscription.id !== subscriptionId,
			);
			if (others.length > 0) {
				const [item] = await findMany(
					"subscription_items",
					[
						{
							field: "subscription_id",
							value: others.map((subscription) => subscription.id),
							operator: "in",
						},
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "ended_at", value: null },
					],
					{ limit: 1 },
				);
				if (item) {
					const subscription = addPrefix("subscriptions", item.subscription_id);
					const meter = addPrefix("meters", item.meter_id!);
					throw new ApiError(
						`Customer ${addPrefix("customers", customerId)} already has subscription ${subscription} billing meter ${meter}, and each subscription on a meter bills all of the customer's usage`,
						"METER_ALREADY_SUBSCRIBED",
						409,
						{ subscription_id: subscription, meter_id: meter },
					);
				}
			}
			if (subscriptions.length < SUBSCRIPTION_ITEM_PAGE) break;
		}
		if (subscriptionId !== null && placedMeterIds.length > 0) {
			const placing = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (placing && placing.current_period_end <= now()) {
				const subscription = addPrefix("subscriptions", placing.id);
				throw new ApiError(
					`Subscription ${subscription} reached the end of its current period and has not renewed yet, so a metered price cannot be placed on it until it renews`,
					"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
					409,
					{ subscription_id: subscription },
				);
			}
		}
	};

	const refuseSharedMeterItem = async (
		subscriptionId: string,
		meterId: string | null,
		placed: boolean,
	): Promise<void> => {
		if (!meterId) return;
		const subscription = await findOne("subscriptions", [
			{ field: "id", value: subscriptionId },
		]);
		if (
			!subscription ||
			ENDED_SUBSCRIPTION_STATUSES.some(
				(status) => status === subscription.status,
			)
		) {
			return;
		}
		await refuseSharedMeterSubscription(
			subscription.customer_id,
			subscription.id,
			[meterId],
			placed ? [meterId] : [],
		);
	};

	const duplicatePriceError = (priceId: string) =>
		new ApiError(
			`Price ${addPrefix("prices", priceId)} is already on a live item of this subscription; raise that item's quantity instead`,
			"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
			409,
			{ price_id: addPrefix("prices", priceId) },
		);

	const refuseRepeatedPrices = (priceIds: string[]): void => {
		const seen = new Set<string>();
		for (const priceId of priceIds) {
			if (seen.has(priceId)) throw duplicatePriceError(priceId);
			seen.add(priceId);
		}
	};

	const refuseLiveItemOnPrice = async (
		subscriptionId: string,
		priceId: string,
		exceptItemId: string | null,
	): Promise<void> => {
		const holder = await findOne("subscription_items", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "price_id", value: priceId },
			{ field: "ended_at", value: null },
			...(exceptItemId
				? [{ field: "id", value: exceptItemId, operator: "ne" as const }]
				: []),
		]);
		if (holder) throw duplicatePriceError(priceId);
	};

	return {
		anyDunningOverride,
		endOrRemoveSubscriptionItem,
		findCheckoutLineItems,
		findLiveSubscriptionWithItems,
		findSubscriptionBillingEndedItems,
		meterWindowsOfOtherSubscriptions,
		refuseIncompleteTierSets,
		refuseLiveItemOnPrice,
		refuseRepeatedPrices,
		refuseSharedMeterItem,
		refuseSharedMeterSubscription,
		subscriptionDunning,
		subscriptionsDunning,
		withoutPausedSubscriptions,
	};
};

export type SubscriptionsHelpers = ReturnType<
	typeof createSubscriptionsHelpers
>;
