import { ApiError } from "@senly/errors";
import { InvoiceBillingReason, InvoiceStatus } from "@senly/shared";
import * as z from "zod";

import type { AdapterOperations } from "@/core/db/hooks";
import { RENEWING_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/billing-period";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbInvoice,
	DbInvoiceLineItem,
	DbPrice,
	DbSubscription,
} from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";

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

const optionalNumericMetadata = z
	.union([z.number(), z.string()])
	.nullable()
	.optional()
	.catch(0);

const meteredUsageMetadataSchema = z.object({
	metered_usage: z.number(),
	credited_usage: optionalNumericMetadata,
	metered_amount: optionalNumericMetadata,
});

const ID_BATCH = 500;

const notVoid: Where = {
	field: "status",
	value: InvoiceStatus.VOID,
	operator: "ne",
};

export const createBillingThresholds = (
	ops: Pick<AdapterOperations, "findOne" | "findMany">,
	pageSize: number = PAGE,
) => {
	const { findOne, findMany } = ops;

	const pages = async function* <T>(
		fetch: (offset: number, limit: number) => Promise<T[]>,
	): AsyncGenerator<T[]> {
		for (let offset = 0; ; offset += pageSize) {
			const page = await fetch(offset, pageSize);
			if (page.length > 0) yield page;
			if (page.length < pageSize) return;
		}
	};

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
	): Promise<
		(
			meterId: string,
			priceId: string,
			livePriceIds: ReadonlySet<string>,
		) => { coveredUsage: number; own: MeteredCoverage }
	> => {
		const invoiceMeters = new Map<
			string,
			{ meterId: string; usageByPrice: Map<string, number> }
		>();
		const own = new Map<string, MeteredCoverage>();
		const lines = await periodThresholdLines(subscriptionId, periodStart, [
			{ field: "meter_id", value: null, operator: "ne" },
		]);
		for (const line of lines) {
			const parsed = meteredUsageMetadataSchema.safeParse(line.metadata);
			if (!line.meter_id || !line.price_id || !parsed.success) {
				continue;
			}
			const meteredUsage = exactInteger(parsed.data.metered_usage);
			const key = `${line.invoice_id}:${line.meter_id}`;
			const invoiceMeter = invoiceMeters.get(key) ?? {
				meterId: line.meter_id,
				usageByPrice: new Map<string, number>(),
			};
			invoiceMeter.usageByPrice.set(
				line.price_id,
				exactInteger(
					(invoiceMeter.usageByPrice.get(line.price_id) ?? 0) + meteredUsage,
				),
			);
			invoiceMeters.set(key, invoiceMeter);
			const window = `${line.meter_id}:${line.price_id}`;
			const current = own.get(window) ?? NO_METERED_COVERAGE;
			own.set(window, {
				usage: exactInteger(current.usage + meteredUsage),
				credited: exactInteger(
					current.credited + exactInteger(parsed.data.credited_usage ?? 0),
				),
				amount: exactInteger(
					current.amount + exactInteger(parsed.data.metered_amount ?? 0),
				),
			});
		}
		return (meterId, priceId, livePriceIds) => {
			let coveredUsage = 0;
			for (const {
				meterId: billedMeter,
				usageByPrice,
			} of invoiceMeters.values()) {
				if (billedMeter !== meterId) continue;
				const ownUsage = usageByPrice.get(priceId);
				if (ownUsage !== undefined) {
					coveredUsage = exactInteger(coveredUsage + ownUsage);
					continue;
				}
				let replaced = 0;
				for (const [billedPrice, usage] of usageByPrice) {
					if (!livePriceIds.has(billedPrice)) {
						replaced = Math.max(replaced, usage);
					}
				}
				coveredUsage = exactInteger(coveredUsage + replaced);
			}
			return {
				coveredUsage,
				own: own.get(`${meterId}:${priceId}`) ?? NO_METERED_COVERAGE,
			};
		};
	};

	const draftThresholdInvoiceIds = async (
		subscriptionId: string,
	): Promise<string[]> =>
		(
			await allInvoices([
				{ field: "subscription_id", value: subscriptionId },
				{ field: "billing_reason", value: InvoiceBillingReason.THRESHOLD },
				{ field: "status", value: InvoiceStatus.DRAFT },
				{ field: "auto_advance", value: true },
			])
		).map((invoice) => invoice.id);

	const periodDiscountAmount = async (
		subscriptionId: string,
		usagePeriodStart: Date,
		discount: {
			id: string;
			type: string;
			value: number;
			maximum_discount_amount: number | null;
		},
		amount: number,
	): Promise<number> => {
		const allowance =
			discount.type === "FIXED_AMOUNT"
				? Math.min(
						discount.value,
						discount.maximum_discount_amount || Number.POSITIVE_INFINITY,
					)
				: discount.maximum_discount_amount;
		if (!allowance || amount <= 0) return amount;
		const lines = await periodThresholdLines(subscriptionId, usagePeriodStart, [
			{ field: "discount_id", value: discount.id },
		]);
		const taken = lines.reduce(
			(sum, line) => exactInteger(sum + exactInteger(line.discount_amount)),
			0,
		);
		return Math.min(amount, Math.max(0, allowance - taken));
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
			throw new ApiError(
				`billing_thresholds cannot be used with ${label}: it uses the VOLUME pricing model`,
				"BILLING_THRESHOLDS_NOT_SUPPORTED",
				400,
			);
		}
		const meter = price.meter_id
			? await findOne("meters", [{ field: "id", value: price.meter_id }])
			: null;
		if (
			meter &&
			THRESHOLD_UNSUPPORTED_AGGREGATIONS.includes(meter.aggregation)
		) {
			throw new ApiError(
				`billing_thresholds cannot be used with ${label}: its meter ${addPrefix("meters", meter.id)} uses ${meter.aggregation} aggregation`,
				"BILLING_THRESHOLDS_NOT_SUPPORTED",
				400,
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

	const refuseUnsupportedBilledPrices = async (
		subscriptionAmountGte: number | null,
		prices: Iterable<DbPrice>,
	): Promise<void> => {
		const list = [...prices];
		if (
			!subscriptionAmountGte &&
			!list.some(
				(price) =>
					price.type === "METERED" && price.billing_threshold_amount_gte,
			)
		) {
			return;
		}
		await refuseUnsupportedPrices(list);
	};

	const refuseUnsupportedItemPrices = async (
		subscriptionId: string,
		priceIds: string[],
	): Promise<void> => {
		const subscription = await findOne("subscriptions", [
			{ field: "id", value: subscriptionId },
		]);
		const unique = [...new Set(priceIds)];
		const prices: DbPrice[] = [];
		for (let index = 0; index < unique.length; index += ID_BATCH) {
			const batch = unique.slice(index, index + ID_BATCH);
			prices.push(
				...(await findMany(
					"prices",
					[{ field: "id", value: batch, operator: "in" }],
					{ limit: batch.length },
				)),
			);
		}
		await refuseUnsupportedBilledPrices(
			subscription?.billing_threshold_amount_gte ?? null,
			prices,
		);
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
		const priceIds: string[] = [];
		for await (const page of pages((offset, limit) =>
			findMany(
				"subscription_items",
				[
					{ field: "subscription_id", value: subscription.id },
					{ field: "ended_at", value: null },
				],
				{ limit, offset, sortBy: { field: "id", direction: "asc" } },
			),
		)) {
			priceIds.push(...page.map((item) => item.price_id));
		}
		const amounts = (await thresholdPrices(priceIds)).flatMap((price) =>
			price.billing_threshold_amount_gte
				? [price.billing_threshold_amount_gte]
				: [],
		);
		return amounts.length > 0 ? Math.min(...amounts) : null;
	};

	const billedSubscriptionIds = async (
		customerId: string,
	): Promise<string[]> => {
		const ids = new Set<string>();
		const unsetIds: string[] = [];
		for await (const page of pages((offset, limit) =>
			findMany(
				"subscriptions",
				[
					{ field: "customer_id", value: customerId },
					{
						field: "status",
						value: RENEWING_SUBSCRIPTION_STATUSES,
						operator: "in",
					},
				],
				{ limit, offset, sortBy: { field: "id", direction: "asc" } },
			),
		)) {
			for (const subscription of page) {
				if (subscription.billing_threshold_amount_gte) {
					ids.add(subscription.id);
				} else {
					unsetIds.push(subscription.id);
				}
			}
		}
		for (let index = 0; index < unsetIds.length; index += ID_BATCH) {
			const batch = unsetIds.slice(index, index + ID_BATCH);
			for await (const page of pages((offset, limit) =>
				findMany(
					"subscription_items",
					[
						{ field: "subscription_id", value: batch, operator: "in" },
						{ field: "ended_at", value: null },
					],
					{ limit, offset, sortBy: { field: "id", direction: "asc" } },
				),
			)) {
				const priced = new Set(
					(await thresholdPrices(page.map((item) => item.price_id))).map(
						(price) => price.id,
					),
				);
				for (const item of page) {
					if (priced.has(item.price_id)) ids.add(item.subscription_id);
				}
			}
		}
		return [...ids];
	};

	return {
		coverage,
		draftThresholdInvoiceIds,
		periodDiscountAmount,
		invoicedUsage,
		refuseUnsupportedPrice,
		refuseUnsupportedPrices,
		refuseUnsupportedBilledPrices,
		refuseUnsupportedItemPrices,
		subscriptionThreshold,
		billedSubscriptionIds,
	};
};
