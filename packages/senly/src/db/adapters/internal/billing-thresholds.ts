import { CodedError } from "@senly/errors";
import {
	InvoiceBillingReason,
	InvoiceStatus,
	SubscriptionStatus,
} from "@senly/shared";

import type { AdapterOperations } from "@/core/db/hooks";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbInvoice,
	DbInvoiceLineItem,
	DbPrice,
	DbSubscription,
} from "@/core/types/db/schema/db";

import { addPrefix } from "../../utils";

export type MeteredCoverage = {
	usage: number;
	credited: number;
	amount: number;
};

export const NO_METERED_COVERAGE: MeteredCoverage = {
	usage: 0,
	credited: 0,
	amount: 0,
};

const THRESHOLD_UNSUPPORTED_AGGREGATIONS: readonly string[] = [
	"LAST_DURING_PERIOD",
	"LAST_EVER",
	"MIN",
	"AVG",
];

const PAGE = 500;

const ID_BATCH = 500;

const notVoid: Where = {
	field: "status",
	value: InvoiceStatus.VOID,
	operator: "ne",
};

export const createBillingThresholds = (
	ops: Pick<AdapterOperations, "findOne" | "findMany">,
) => {
	const { findOne, findMany } = ops;

	const allInvoices = async (where: Where[]): Promise<DbInvoice[]> => {
		const invoices: DbInvoice[] = [];
		for (let offset = 0; ; offset += PAGE) {
			const page = await findMany("invoices", where, {
				limit: PAGE,
				offset,
				sortBy: { field: "id", direction: "asc" },
			});
			invoices.push(...page);
			if (page.length < PAGE) return invoices;
		}
	};

	const allLines = async (
		invoiceIds: string[],
		where: Where[],
	): Promise<DbInvoiceLineItem[]> => {
		const lines: DbInvoiceLineItem[] = [];
		for (let index = 0; index < invoiceIds.length; index += ID_BATCH) {
			const scope: Where[] = [
				{
					field: "invoice_id",
					value: invoiceIds.slice(index, index + ID_BATCH),
					operator: "in",
				},
				...where,
			];
			for (let offset = 0; ; offset += PAGE) {
				const page = await findMany("invoice_line_items", scope, {
					limit: PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				});
				lines.push(...page);
				if (page.length < PAGE) break;
			}
		}
		return lines;
	};

	const periodThresholdLines = async (
		subscriptionId: string,
		periodStart: Date,
		where: Where[],
	): Promise<DbInvoiceLineItem[]> => {
		const invoices = await allInvoices([
			{ field: "subscription_id", value: subscriptionId },
			{ field: "billing_reason", value: InvoiceBillingReason.THRESHOLD },
			notVoid,
			{ field: "period_end", value: periodStart, operator: "gt" },
		]);
		if (invoices.length === 0) return [];
		return allLines(
			invoices.map((invoice) => invoice.id),
			[{ field: "period_start", value: periodStart }, ...where],
		);
	};

	const coverage = async (
		subscriptionId: string,
		periodStart: Date,
	): Promise<(meterId: string, priceId: string) => MeteredCoverage> => {
		const usageByMeter = new Map<string, number>();
		const billedByMeter = new Map<string, MeteredCoverage>();
		const billedByPrice = new Map<string, MeteredCoverage>();
		const countedInvoiceMeters = new Set<string>();
		const lines = await periodThresholdLines(subscriptionId, periodStart, [
			{ field: "meter_id", value: null, operator: "ne" },
		]);
		const add = (
			totals: Map<string, MeteredCoverage>,
			key: string,
			credited: number,
			amount: number,
		) => {
			const current = totals.get(key) ?? NO_METERED_COVERAGE;
			totals.set(key, {
				usage: 0,
				credited: current.credited + credited,
				amount: current.amount + amount,
			});
		};
		for (const line of lines) {
			const metadata = line.metadata as Record<string, unknown> | null;
			if (!line.meter_id || typeof metadata?.metered_usage !== "number") {
				continue;
			}
			const invoiceMeter = `${line.invoice_id}:${line.meter_id}`;
			if (!countedInvoiceMeters.has(invoiceMeter)) {
				countedInvoiceMeters.add(invoiceMeter);
				usageByMeter.set(
					line.meter_id,
					(usageByMeter.get(line.meter_id) ?? 0) + metadata.metered_usage,
				);
			}
			const credited = Number(metadata.credited_usage ?? 0);
			const amount = Number(metadata.metered_amount ?? 0);
			add(billedByMeter, line.meter_id, credited, amount);
			add(billedByPrice, `${line.meter_id}:${line.price_id}`, credited, amount);
		}
		return (meterId, priceId) => {
			const usage = usageByMeter.get(meterId) ?? 0;
			if (usage === 0) return NO_METERED_COVERAGE;
			const billed =
				billedByPrice.get(`${meterId}:${priceId}`) ??
				billedByMeter.get(meterId) ??
				NO_METERED_COVERAGE;
			return { usage, credited: billed.credited, amount: billed.amount };
		};
	};

	const discountTaken = async (
		subscription: DbSubscription,
		discountId: string,
		withPeriodInvoice: boolean,
	): Promise<number> => {
		const lines = await periodThresholdLines(
			subscription.id,
			subscription.current_period_start,
			[{ field: "discount_id", value: discountId }],
		);
		if (withPeriodInvoice) {
			const periodInvoices = await allInvoices([
				{ field: "subscription_id", value: subscription.id },
				{ field: "period_start", value: subscription.current_period_start },
				{ field: "proration_purpose", value: null },
				notVoid,
			]);
			lines.push(
				...(await allLines(
					periodInvoices.map((invoice) => invoice.id),
					[{ field: "discount_id", value: discountId }],
				)),
			);
		}
		return lines.reduce((sum, line) => sum + line.discount_amount, 0);
	};

	const invoicedUsage = async (
		customerId: string,
		timestamp: Date,
		meterIds: ReadonlySet<string>,
	): Promise<string | null> => {
		if (meterIds.size === 0) return null;
		const invoices = await allInvoices([
			{ field: "customer_id", value: customerId },
			{ field: "billing_reason", value: InvoiceBillingReason.THRESHOLD },
			notVoid,
			{ field: "period_end", value: timestamp, operator: "gt" },
		]);
		if (invoices.length === 0) return null;
		const [line] = await allLines(
			invoices.map((invoice) => invoice.id),
			[
				{ field: "meter_id", value: [...meterIds], operator: "in" },
				{ field: "period_start", value: timestamp, operator: "lte" },
				{ field: "period_end", value: timestamp, operator: "gt" },
			],
		);
		if (!line) return null;
		return (
			invoices.find((invoice) => invoice.id === line.invoice_id)
				?.subscription_id ?? null
		);
	};

	const refuseUnsupportedPrice = async (
		price: { type: string; model: string | null; meter_id: string | null },
		label: string,
	): Promise<void> => {
		if (price.type !== "METERED") return;
		if (price.model === "VOLUME") {
			throw new CodedError(
				`billing_thresholds cannot be used with ${label}: it uses the VOLUME pricing model`,
				"BILLING_THRESHOLDS_NOT_SUPPORTED",
			);
		}
		const meter = price.meter_id
			? await findOne("meters", [{ field: "id", value: price.meter_id }])
			: null;
		if (
			meter &&
			THRESHOLD_UNSUPPORTED_AGGREGATIONS.includes(meter.aggregation)
		) {
			throw new CodedError(
				`billing_thresholds cannot be used with ${label}: its meter ${addPrefix("meters", meter.id)} uses ${meter.aggregation} aggregation`,
				"BILLING_THRESHOLDS_NOT_SUPPORTED",
			);
		}
	};

	const refuseUnsupportedPrices = async (
		prices: Iterable<DbPrice>,
	): Promise<void> => {
		for (const price of prices) {
			await refuseUnsupportedPrice(
				{ type: price.type, model: price.model, meter_id: price.meter_id },
				`price ${addPrefix("prices", price.id)}`,
			);
		}
	};

	const thresholdPrices = async (priceIds: string[]): Promise<DbPrice[]> => {
		const prices: DbPrice[] = [];
		const unique = [...new Set(priceIds)];
		for (let index = 0; index < unique.length; index += ID_BATCH) {
			const batch = unique.slice(index, index + ID_BATCH);
			prices.push(
				...(await findMany(
					"prices",
					[
						{ field: "id", value: batch, operator: "in" },
						{ field: "type", value: "METERED" },
						{
							field: "billing_threshold_amount_gte",
							value: null,
							operator: "ne",
						},
					],
					{ limit: batch.length },
				)),
			);
		}
		return prices;
	};

	const subscriptionThreshold = async (
		subscription: DbSubscription,
	): Promise<number | null> => {
		if (subscription.billing_threshold_amount_gte) {
			return subscription.billing_threshold_amount_gte;
		}
		const items = await findMany(
			"subscription_items",
			[
				{ field: "subscription_id", value: subscription.id },
				{ field: "ended_at", value: null },
			],
			{ limit: PAGE },
		);
		const amounts = (
			await thresholdPrices(items.map((item) => item.price_id))
		).flatMap((price) =>
			price.billing_threshold_amount_gte
				? [price.billing_threshold_amount_gte]
				: [],
		);
		return amounts.length > 0 ? Math.min(...amounts) : null;
	};

	const billedSubscriptionIds = async (
		customerId: string,
	): Promise<string[]> => {
		const subscriptions = await findMany(
			"subscriptions",
			[
				{ field: "customer_id", value: customerId },
				{ field: "status", value: SubscriptionStatus.ACTIVE },
			],
			{ limit: 1000 },
		);
		const ids = new Set(
			subscriptions
				.filter((subscription) => subscription.billing_threshold_amount_gte)
				.map((subscription) => subscription.id),
		);
		const unset = subscriptions.filter(
			(subscription) => !subscription.billing_threshold_amount_gte,
		);
		if (unset.length === 0) return [...ids];
		const items = await findMany(
			"subscription_items",
			[
				{
					field: "subscription_id",
					value: unset.map((subscription) => subscription.id),
					operator: "in",
				},
				{ field: "ended_at", value: null },
			],
			{ limit: 10_000 },
		);
		if (items.length === 0) return [...ids];
		const priced = new Set(
			(await thresholdPrices(items.map((item) => item.price_id))).map(
				(price) => price.id,
			),
		);
		for (const item of items) {
			if (priced.has(item.price_id)) ids.add(item.subscription_id);
		}
		return [...ids];
	};

	return {
		coverage,
		discountTaken,
		invoicedUsage,
		refuseUnsupportedPrice,
		refuseUnsupportedPrices,
		subscriptionThreshold,
		billedSubscriptionIds,
	};
};
