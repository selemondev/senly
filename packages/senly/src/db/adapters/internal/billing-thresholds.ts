import { ApiError } from "@senly/errors";
import { InvoiceBillingReason, InvoiceStatus } from "@senly/shared";
import * as z from "zod";

import type { AdapterOperations } from "@/core/db/hooks";
import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import { RENEWING_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/billing-period";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbDiscountRedemption,
	DbInvoice,
	DbInvoiceLineItem,
	DbPrice,
	DbSubscription,
} from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import {
	jsonValueSchema,
	type Metadata,
	metadataSchema,
} from "@/core/utils/metadata";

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

export const thresholdPricingError = (
	model: string | null,
	label: string,
	meter: { id: string; aggregation: string } | null,
): ApiError | null => {
	if (model === "VOLUME") {
		return new ApiError(
			`billing_thresholds cannot be used with ${label}: it uses the VOLUME pricing model`,
			"BILLING_THRESHOLDS_NOT_SUPPORTED",
			400,
		);
	}
	if (meter && THRESHOLD_UNSUPPORTED_AGGREGATIONS.includes(meter.aggregation)) {
		return new ApiError(
			`billing_thresholds cannot be used with ${label}: its meter ${addPrefix("meters", meter.id)} uses ${meter.aggregation} aggregation`,
			"BILLING_THRESHOLDS_NOT_SUPPORTED",
			400,
		);
	}
	return null;
};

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

const LINE_DISCOUNTS = "_senly_threshold_discount_amounts";

const lineDiscount = z.object({
	discount_id: z.uuid(),
	amount: z.int().positive(),
});
export type LineDiscount = z.infer<typeof lineDiscount>;
const discountAmountsSchema = z.object({
	[LINE_DISCOUNTS]: z.object({
		amounts: z.array(lineDiscount).max(MAX_STACKED_DISCOUNTS_LIMIT),
		merchant: jsonValueSchema.optional(),
	}),
});

export const lineDiscountAmounts = (line: DbInvoiceLineItem) => {
	if (!line.discount_id || !line.discount_amount) return [];
	const parsed = discountAmountsSchema.safeParse(line.metadata);
	if (!parsed.success) return [];
	const { amounts } = parsed.data[LINE_DISCOUNTS];
	return amounts[0]?.discount_id === line.discount_id &&
		amounts.reduce((sum, entry) => sum + entry.amount, 0) ===
			line.discount_amount
		? amounts
		: [];
};

export const storedLineMetadata = (
	metadata: Metadata,
	amounts: LineDiscount[] = [],
): Metadata => {
	const merchant = metadata[LINE_DISCOUNTS];
	if (
		!amounts.length &&
		(merchant === undefined ||
			!discountAmountsSchema.safeParse(metadata).success)
	)
		return metadata;
	return {
		...metadata,
		[LINE_DISCOUNTS]: { amounts, ...(merchant !== undefined && { merchant }) },
	};
};

export const visibleLineMetadata = (metadata: Metadata): Metadata => {
	if (!metadata || !Object.hasOwn(metadata, LINE_DISCOUNTS)) return metadata;
	const parsed = discountAmountsSchema.safeParse(metadata);
	if (!parsed.success) return metadata;
	const { merchant } = parsed.data[LINE_DISCOUNTS];
	const { [LINE_DISCOUNTS]: _, ...visible } = metadata;
	if (merchant !== undefined) visible[LINE_DISCOUNTS] = merchant;
	return visible;
};

export const editedLineMetadata = (
	line: DbInvoiceLineItem,
	next: Metadata | null | undefined,
	recalculated: { id: string; amount: number } | null | undefined,
	threshold: boolean,
): Metadata | null | undefined => {
	if (next === undefined && recalculated === undefined) return undefined;
	const metered = threshold && line.meter_id;
	const usage = metered
		? meteredUsageMetadataSchema.safeParse(line.metadata)
		: null;
	const original = lineDiscountAmounts(line);
	if (!metered && !original.length && next === undefined) return undefined;
	const amounts =
		recalculated === undefined
			? original
			: metered && recalculated?.amount
				? [{ discount_id: recalculated.id, amount: recalculated.amount }]
				: [];
	const visible =
		next === undefined
			? visibleLineMetadata(metadataSchema.parse(line.metadata ?? {}))
			: next;
	if (!visible && !usage?.success && !amounts.length) return visible;
	const metadata: Metadata = { ...visible, ...(usage?.success && usage.data) };
	if (line.meter_id) delete metadata[LINE_DISCOUNTS];
	return storedLineMetadata(metadata, amounts);
};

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

	const periodDiscounts = async (
		invoices: DbInvoice[],
		lines: DbInvoiceLineItem[],
		invoiceLines: DbInvoiceLineItem[],
	): Promise<Map<string, number>> => {
		const totals = new Map<string, number>();
		const add = (id: string, amount: number) => {
			totals.set(
				id,
				exactInteger((totals.get(id) ?? 0) + exactInteger(amount)),
			);
		};
		const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
		const legacy = new Map<
			string,
			{ discountId: string; amount: number; currency: string }
		>();
		const discountedLines = new Map<string, number>();
		for (const line of invoiceLines) {
			if (line.discount_amount > 0) {
				discountedLines.set(
					line.invoice_id,
					(discountedLines.get(line.invoice_id) ?? 0) + 1,
				);
			}
		}
		for (const line of lines) {
			if (!line.discount_id || !line.discount_amount) continue;
			const amounts = lineDiscountAmounts(line);
			if (amounts.length > 0) {
				for (const entry of amounts) add(entry.discount_id, entry.amount);
				continue;
			}
			const invoice = byId.get(line.invoice_id);
			if (
				line.meter_id &&
				invoice &&
				discountedLines.get(line.invoice_id) === 1 &&
				invoice.currency === line.currency &&
				invoice.discount === line.discount_amount
			) {
				legacy.set(line.invoice_id, {
					discountId: line.discount_id,
					amount: line.discount_amount,
					currency: line.currency,
				});
			} else {
				add(line.discount_id, line.discount_amount);
			}
		}
		const invoiceIds = [...legacy.keys()];
		const redemptions = new Map<string, DbDiscountRedemption[]>();
		for (let index = 0; index < invoiceIds.length; index += ID_BATCH) {
			const batch = invoiceIds.slice(index, index + ID_BATCH);
			for await (const page of pages((offset, limit) =>
				findMany(
					"discount_redemptions",
					[{ field: "invoice_id", value: batch, operator: "in" }],
					{ limit, offset, sortBy: { field: "id", direction: "asc" } },
				),
			)) {
				for (const row of page) {
					if (!row.invoice_id) continue;
					const group = redemptions.get(row.invoice_id) ?? [];
					group.push(row);
					redemptions.set(row.invoice_id, group);
				}
			}
		}
		for (const [invoiceId, line] of legacy) {
			const invoice = byId.get(invoiceId);
			const rows = redemptions.get(invoiceId) ?? [];
			const ids = new Set(rows.map((row) => row.discount_id));
			if (
				invoice?.subscription_id &&
				rows.length > 1 &&
				ids.size === rows.length &&
				ids.has(line.discountId) &&
				rows.every(
					(row) =>
						row.subscription_id === invoice.subscription_id &&
						row.customer_id === invoice.customer_id &&
						row.currency === line.currency &&
						row.discount_amount > 0,
				) &&
				rows.reduce((sum, row) => sum + BigInt(row.discount_amount), 0n) ===
					BigInt(line.amount)
			) {
				for (const row of rows) add(row.discount_id, row.discount_amount);
			} else {
				add(line.discountId, line.amount);
			}
		}
		return totals;
	};

	const periodThresholdLines = async (
		subscriptionId: string,
		periodStart: Date,
		currency?: string,
	) => {
		const invoices = await allInvoices([
			{ field: "subscription_id", value: subscriptionId },
			{ field: "billing_reason", value: InvoiceBillingReason.THRESHOLD },
			...(currency ? [{ field: "currency", value: currency }] : []),
			notVoid,
			{ field: "period_end", value: periodStart, operator: "gt" },
		]);
		const invoiceLines = await allLines(
			invoices.map((invoice) => invoice.id),
			[],
		);
		const lines = invoiceLines.filter(
			(line) =>
				line.period_start?.getTime() === periodStart.getTime() &&
				(!currency || line.currency === currency),
		);
		let amounts: Promise<Map<string, number>> | undefined;
		return {
			lines,
			discounts: () =>
				(amounts ??= periodDiscounts(invoices, lines, invoiceLines)),
		};
	};

	const coverage = (lines: readonly DbInvoiceLineItem[]) => {
		const invoiceMeters = new Map<
			string,
			{ meterId: string; usageByPrice: Map<string, number> }
		>();
		const own = new Map<string, MeteredCoverage>();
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
		return (
			meterId: string,
			priceId: string,
			livePriceIds: ReadonlySet<string>,
		) => {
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
		period?: Awaited<ReturnType<typeof periodThresholdLines>>,
	): Promise<number> => {
		const allowance =
			discount.type === "FIXED_AMOUNT"
				? Math.min(
						discount.value,
						discount.maximum_discount_amount || Number.POSITIVE_INFINITY,
					)
				: discount.maximum_discount_amount;
		if (!allowance || amount <= 0) return amount;
		const history =
			period ?? (await periodThresholdLines(subscriptionId, usagePeriodStart));
		const taken = (await history.discounts()).get(discount.id) ?? 0;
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
		const meter =
			price.model !== "VOLUME" && price.meter_id
				? await findOne("meters", [{ field: "id", value: price.meter_id }])
				: null;
		const error = thresholdPricingError(
			price.model,
			label,
			meter && { id: meter.id, aggregation: meter.aggregation },
		);
		if (error) throw error;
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

	const meteredPrices = async (priceIds: string[]): Promise<DbPrice[]> => {
		const unique = [...new Set(priceIds)];
		const prices: DbPrice[] = [];
		for (let index = 0; index < unique.length; index += ID_BATCH) {
			const batch = unique.slice(index, index + ID_BATCH);
			prices.push(
				...(await findMany(
					"prices",
					[
						{ field: "id", value: batch, operator: "in" },
						{ field: "type", value: "METERED" },
					],
					{ limit: batch.length },
				)),
			);
		}
		return prices;
	};

	const priceThresholdsIn = async (
		currency: string,
		prices: Iterable<DbPrice>,
	): Promise<Map<string, number>> => {
		const amounts = new Map<string, number>();
		const optionIds: string[] = [];
		for (const price of prices) {
			if (price.type !== "METERED") continue;
			if (price.currency !== currency) {
				optionIds.push(price.id);
			} else if (price.billing_threshold_amount_gte) {
				amounts.set(price.id, exactInteger(price.billing_threshold_amount_gte));
			}
		}
		for (let index = 0; index < optionIds.length; index += ID_BATCH) {
			const batch = optionIds.slice(index, index + ID_BATCH);
			const options = await findMany(
				"price_currency_options",
				[
					{ field: "price_id", value: batch, operator: "in" },
					{ field: "currency", value: currency },
					{
						field: "billing_threshold_amount_gte",
						value: null,
						operator: "ne",
					},
				],
				{ limit: batch.length },
			);
			for (const option of options) {
				if (option.billing_threshold_amount_gte) {
					amounts.set(
						option.price_id,
						exactInteger(option.billing_threshold_amount_gte),
					);
				}
			}
		}
		return amounts;
	};

	const refuseUnsupportedBilledPrices = async (
		currency: string,
		threshold: number | null,
		prices: Iterable<DbPrice>,
	): Promise<void> => {
		const list = [...prices];
		if (threshold || (await priceThresholdsIn(currency, list)).size > 0) {
			await refuseUnsupportedPrices(list);
		}
	};

	const refuseUnsupportedItemPrices = async (
		subscriptionId: string,
		priceIds: string[],
	): Promise<void> => {
		const subscription = await findOne("subscriptions", [
			{ field: "id", value: subscriptionId },
		]);
		if (!subscription) {
			throw new Error(`Subscription ${subscriptionId} not found`);
		}
		await refuseUnsupportedBilledPrices(
			subscription.currency,
			subscription.billing_threshold_amount_gte,
			await meteredPrices(priceIds),
		);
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
		const amounts = await priceThresholdsIn(
			subscription.currency,
			await meteredPrices(priceIds),
		);
		return amounts.size > 0 ? Math.min(...amounts.values()) : null;
	};

	const billedSubscriptionIds = async (
		customerId: string,
	): Promise<string[]> => {
		const ids = new Set<string>();
		const unsetByCurrency = new Map<string, string[]>();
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
					const group = unsetByCurrency.get(subscription.currency) ?? [];
					group.push(subscription.id);
					unsetByCurrency.set(subscription.currency, group);
				}
			}
		}
		for (const [currency, unsetIds] of unsetByCurrency) {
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
					const priced = await priceThresholdsIn(
						currency,
						await meteredPrices(page.map((item) => item.price_id)),
					);
					for (const item of page) {
						if (priced.has(item.price_id)) ids.add(item.subscription_id);
					}
				}
			}
		}
		return [...ids];
	};

	return {
		periodThresholdLines,
		coverage,
		draftThresholdInvoiceIds,
		periodDiscountAmount,
		invoicedUsage,
		meteredPrices,
		refuseUnsupportedPrice,
		refuseUnsupportedPrices,
		refuseUnsupportedBilledPrices,
		refuseUnsupportedItemPrices,
		subscriptionThreshold,
		billedSubscriptionIds,
	};
};
