import { ReportRangeTooLargeError } from "@senly/errors";
import {
	EventsEnum,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	Price,
	SubscriptionStatus,
} from "@senly/shared";
import * as z from "zod";

import { validationFailure } from "@/core/api/utils/validation-errors";
import {
	type AdapterOperations,
	getAdapterOperations,
	type ModelMap,
} from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { parseVatBasis, type VatBasis } from "@/core/ledger/tax-allocation";
import {
	type ChurnReportResponse,
	type MrrReportResponse,
	type ReportRequest,
	type RevenueReportResponse,
	type UsageRevenueReportResponse,
} from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { Where } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

import {
	type BillingInterval,
	addShares,
	monthlyShare,
	roundMonthly,
	type MonthlyShare,
	type MrrMovements,
	mrrMovements,
	type ReportInterval,
	type ReportPeriod,
	reportPeriods,
} from "./mrr";

const MAX_REPORT_PERIODS = 366;
const PAGE_SIZE = 5_000;
const ID_CHUNK = 2_000;
const BULK_LIMIT = 100_000;
const LINE_SCAN_FACTOR = 4;
const DAY_SECONDS = 86_400;
const FIXED_PERIOD_SECONDS: Partial<Record<ReportInterval, number>> = {
	day: DAY_SECONDS,
	week: 7 * DAY_SECONDS,
};
const COUNTED_INVOICE_STATUSES = [
	InvoiceStatus.OPEN,
	InvoiceStatus.PAID,
	InvoiceStatus.UNCOLLECTIBLE,
];
const NEVER_STARTED_STATUSES: ReadonlySet<string> = new Set([
	SubscriptionStatus.INCOMPLETE,
	SubscriptionStatus.INCOMPLETE_EXPIRED,
]);

type ReportRange = {
	start: number;
	end: number;
	interval: ReportInterval;
	periods: ReportPeriod[];
};

const resolveRange = (
	query: ReportRequest,
	nowSeconds: number,
): ReportRange => {
	const end = query.end ?? nowSeconds;
	const endDate = new Date(end * 1000);
	const start =
		query.start ??
		(query.interval === "month"
			? Date.UTC(
					endDate.getUTCFullYear() - 1,
					endDate.getUTCMonth(),
					endDate.getUTCDate(),
					endDate.getUTCHours(),
					endDate.getUTCMinutes(),
					endDate.getUTCSeconds(),
				) / 1000
			: end - (query.interval === "week" ? 12 * 7 : 30) * DAY_SECONDS);
	if (start >= end) {
		throw validationFailure("query", [
			{
				message:
					"start must be earlier than end. Send a start before the end time, which defaults to now.",
				path: ["start"],
			},
		]);
	}
	const periods = reportPeriods({
		start,
		end,
		interval: query.interval,
		limit: MAX_REPORT_PERIODS,
	});
	if (periods.length > MAX_REPORT_PERIODS) {
		throw new ReportRangeTooLargeError({
			interval: query.interval,
			start,
			end,
			limit: MAX_REPORT_PERIODS,
		});
	}
	return { start, end, interval: query.interval, periods };
};

const chunks = <T>(values: readonly T[], size = ID_CHUNK): T[][] => {
	const out: T[][] = [];
	for (let index = 0; index < values.length; index += size) {
		out.push(values.slice(index, index + size));
	}
	return out;
};

const toSeconds = (value: Date | null) =>
	value === null ? null : Math.floor(value.getTime() / 1000);

type SubscriptionTimeline = {
	customerId: string;
	currency: string;
	createdAt: number;
	endedAt: number | null;
	invoices: Array<{ id: string; periodStart: number; monthly: MonthlyShare }>;
	inactive: Array<{ from: number; to: number | null }>;
};

const INACTIVE_STATUSES: ReadonlySet<string> = new Set([
	SubscriptionStatus.UNPAID,
	SubscriptionStatus.PAUSED,
]);
const STATUS_EVENT_TYPES = [
	EventsEnum.SUBSCRIPTION_UPDATED,
	EventsEnum.SUBSCRIPTION_PAUSED,
	EventsEnum.SUBSCRIPTION_RESUMED,
];

const statusEventDataSchema = z.object({
	subscription: z.object({ status: z.string() }),
});

const statusOf = (event: ModelMap["events"]["select"]): string | null => {
	const parsed = statusEventDataSchema.safeParse(event.data);
	if (parsed.success) return parsed.data.subscription.status;
	if (event.type === EventsEnum.SUBSCRIPTION_PAUSED) {
		return SubscriptionStatus.PAUSED;
	}
	if (event.type === EventsEnum.SUBSCRIPTION_RESUMED) {
		return SubscriptionStatus.ACTIVE;
	}
	return null;
};

type PageQueryOptions = {
	limit: number;
	sortBy: { field: string; direction: "asc" | "desc" };
	select?: string[];
};

const findAll = async <
	M extends
		| "events"
		| "invoice_line_items"
		| "invoices"
		| "ledger_entries"
		| "subscriptions",
>(
	ops: AdapterOperations,
	model: M,
	where: Where[],
	select?: string[],
): Promise<Array<ModelMap[M]["select"]>> => {
	const rows: Array<ModelMap[M]["select"]> = [];
	const options: PageQueryOptions = {
		limit: PAGE_SIZE,
		sortBy: { field: "id", direction: "asc" },
	};
	if (select) {
		options.select = select;
	}
	for (let after: string | number | undefined; ;) {
		const page = await ops.findMany(
			model,
			after === undefined
				? where
				: [...where, { field: "id", value: after, operator: "gt" }],
			options,
		);
		rows.push(...page);
		const last = page.at(-1);
		if (page.length < PAGE_SIZE || !last) return rows;
		after = last.id;
	}
};

const byId = (left: { id: string | number }, right: { id: string | number }) =>
	left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

const findBulk = async <M extends "invoice_line_items" | "invoices">(
	ops: AdapterOperations,
	model: M,
	where: Where[],
	select: string[],
): Promise<Array<ModelMap[M]["select"]>> => {
	const rows = await ops.findMany(model, where, { limit: BULK_LIMIT, select });
	if (rows.length < BULK_LIMIT) return rows;
	return findAll(ops, model, where, select);
};

const loadInactiveIntervals = async (
	ops: AdapterOperations,
	subscriptionIds: readonly string[],
	end: number,
): Promise<Map<string, SubscriptionTimeline["inactive"]>> => {
	const events: ModelMap["events"]["select"][] = [];
	for (const ids of chunks(subscriptionIds)) {
		events.push(
			...(await findAll(ops, "events", [
				{ field: "object_type", value: "subscription" },
				{
					field: "object_id",
					value: [...ids, ...ids.map((id) => addPrefix("subscriptions", id))],
					operator: "in",
				},
				{ field: "type", value: STATUS_EVENT_TYPES, operator: "in" },
				{ field: "created_at", value: new Date(end * 1000), operator: "lte" },
			])),
		);
	}
	events.sort(
		(left, right) => left.created_at.getTime() - right.created_at.getTime(),
	);
	const intervals = new Map<string, SubscriptionTimeline["inactive"]>();
	for (const event of events) {
		const status = statusOf(event);
		if (!status || !event.object_id) continue;
		const subscriptionId = stripPrefix(event.object_id);
		const list = intervals.get(subscriptionId) ?? [];
		const open = list.at(-1)?.to === null ? list.at(-1) : undefined;
		const at = toSeconds(event.created_at)!;
		if (INACTIVE_STATUSES.has(status) && !open) {
			list.push({ from: at, to: null });
		} else if (!INACTIVE_STATUSES.has(status) && open) {
			open.to = at;
		}
		intervals.set(subscriptionId, list);
	}
	return intervals;
};

type RecurringPrice = { interval: BillingInterval; count: number | null };

const LINE_FIELDS = [
	"id",
	"invoice_id",
	"price_id",
	"amount",
	"discount_amount",
];
const INVOICE_FIELDS = ["id", "subscription_id", "period_start", "currency"];
const SUBSCRIPTION_FIELDS = [
	"id",
	"customer_id",
	"currency",
	"status",
	"created_at",
	"ended_at",
	"paused_at",
	"updated_at",
];

type ReportLine = {
	id: string | number;
	invoice_id: string;
	price_id: string | null;
	amount: number;
	discount_amount: number;
};

const toLine = (row: ModelMap["invoice_line_items"]["select"]): ReportLine => ({
	id: row.id,
	invoice_id: row.invoice_id,
	price_id: row.price_id,
	amount: row.amount,
	discount_amount: row.discount_amount,
});

const addMonthly = async (
	ops: AdapterOperations,
	lines: ReportLine[],
	prices: Map<string, RecurringPrice | null>,
	monthly: Map<string, MonthlyShare>,
): Promise<void> => {
	const unknownPriceIds = [
		...new Set(
			lines.flatMap((line) =>
				line.price_id && !prices.has(line.price_id) ? [line.price_id] : [],
			),
		),
	];
	for (const priceIds of chunks(unknownPriceIds)) {
		for (const id of priceIds) prices.set(id, null);
		for (const price of await ops.findMany(
			"prices",
			[{ field: "id", value: priceIds, operator: "in" }],
			{ limit: priceIds.length },
		)) {
			if (price.type === Price.RECURRING && price.billing_interval) {
				prices.set(price.id, {
					interval: price.billing_interval,
					count: price.billing_interval_count,
				});
			}
		}
	}

	for (const line of lines.sort(byId)) {
		const price = line.price_id ? prices.get(line.price_id) : undefined;
		if (!price) continue;
		monthly.set(
			line.invoice_id,
			addShares(
				monthly.get(line.invoice_id),
				monthlyShare(
					exactInteger(line.amount) - exactInteger(line.discount_amount),
					price.interval,
					price.count,
				),
			),
		);
	}
};

const monthlyByInvoice = async (
	ops: AdapterOperations,
	invoiceIds: readonly string[],
	prices: Map<string, RecurringPrice | null>,
): Promise<Map<string, MonthlyShare>> => {
	const monthly = new Map<string, MonthlyShare>();
	for (const ids of chunks(invoiceIds)) {
		const lines = await findBulk(
			ops,
			"invoice_line_items",
			[{ field: "invoice_id", value: ids, operator: "in" }],
			LINE_FIELDS,
		);
		await addMonthly(ops, lines.map(toLine), prices, monthly);
	}
	return monthly;
};

const monthlyByLineScan = async (
	ops: AdapterOperations,
	invoiceIds: ReadonlySet<string>,
	prices: Map<string, RecurringPrice | null>,
): Promise<Map<string, MonthlyShare>> => {
	const monthly = new Map<string, MonthlyShare>();
	for (let after: string | number | undefined; ;) {
		const page = await ops.findMany(
			"invoice_line_items",
			after === undefined
				? []
				: [{ field: "id", value: after, operator: "gt" }],
			{
				limit: PAGE_SIZE,
				sortBy: { field: "id", direction: "asc" },
				select: LINE_FIELDS,
			},
		);
		await addMonthly(
			ops,
			page.flatMap((line) =>
				invoiceIds.has(line.invoice_id) ? [toLine(line)] : [],
			),
			prices,
			monthly,
		);
		const last = page.at(-1);
		if (page.length < PAGE_SIZE || !last) return monthly;
		after = last.id;
	}
};

const monthlyForInvoices = async (
	ops: AdapterOperations,
	invoiceIds: readonly string[],
	prices: Map<string, RecurringPrice | null>,
): Promise<Map<string, MonthlyShare>> => {
	const scanLimit = LINE_SCAN_FACTOR * invoiceIds.length;
	const probe = await ops.findMany("invoice_line_items", [], {
		limit: scanLimit + 1,
		select: ["id"],
	});
	return probe.length <= scanLimit
		? monthlyByLineScan(ops, new Set(invoiceIds), prices)
		: monthlyByInvoice(ops, invoiceIds, prices);
};

type CountedInvoice = {
	id: string;
	subscriptionId: string;
	currency: string;
	periodStart: number;
	monthly: MonthlyShare;
};

const latestInvoicesBefore = async (
	ops: AdapterOperations,
	subscriptionIds: readonly string[],
	subscriptionCurrencies: ReadonlyMap<string, string>,
	start: number,
	prices: Map<string, RecurringPrice | null>,
): Promise<CountedInvoice[]> => {
	const found: CountedInvoice[] = [];
	for (const ids of chunks(subscriptionIds)) {
		const unresolved = new Set(ids);
		let cursor: { at: Date; seen: string[] } | undefined;
		while (unresolved.size > 0) {
			const where: Where[] = [
				{ field: "subscription_id", value: [...unresolved], operator: "in" },
				{ field: "status", value: COUNTED_INVOICE_STATUSES, operator: "in" },
				cursor
					? { field: "period_start", value: cursor.at, operator: "lte" }
					: {
							field: "period_start",
							value: new Date(start * 1000),
							operator: "lt",
						},
			];
			if (cursor) {
				where.push({ field: "id", value: cursor.seen, operator: "not_in" });
			}
			const page = await ops.findMany("invoices", where, {
				limit: PAGE_SIZE,
				sortBy: { field: "period_start", direction: "desc" },
				select: INVOICE_FIELDS,
			});
			const monthly = await monthlyByInvoice(
				ops,
				page.map((row) => row.id),
				prices,
			);
			for (const invoice of page) {
				const amount = monthly.get(invoice.id);
				if (
					amount === undefined ||
					!invoice.subscription_id ||
					!invoice.period_start ||
					!unresolved.has(invoice.subscription_id) ||
					String(invoice.currency) !==
						subscriptionCurrencies.get(invoice.subscription_id)
				) {
					continue;
				}
				unresolved.delete(invoice.subscription_id);
				found.push({
					id: invoice.id,
					subscriptionId: invoice.subscription_id,
					currency: String(invoice.currency),
					periodStart: toSeconds(invoice.period_start)!,
					monthly: amount,
				});
			}
			const at = page.at(-1)?.period_start;
			if (page.length < PAGE_SIZE || !at) break;
			const seen = page
				.filter((row) => row.period_start?.getTime() === at.getTime())
				.map((row) => row.id);
			const carried =
				cursor && cursor.at.getTime() === at.getTime() ? cursor.seen : [];
			cursor = { at, seen: [...carried, ...seen] };
		}
	}
	return found;
};

const loadSubscriptionTimelines = async (
	ops: AdapterOperations,
	range: Pick<ReportRange, "start" | "end">,
): Promise<SubscriptionTimeline[]> => {
	const subscriptions = (
		await findAll(
			ops,
			"subscriptions",
			[
				{
					field: "created_at",
					value: new Date(range.end * 1000),
					operator: "lte",
				},
			],
			SUBSCRIPTION_FIELDS,
		)
	).filter((row) => !NEVER_STARTED_STATUSES.has(row.status));
	const subscriptionIds = subscriptions.map((row) => row.id);
	const subscriptionCurrencies = new Map(
		subscriptions.map((row) => [row.id, String(row.currency)]),
	);
	const prices = new Map<string, RecurringPrice | null>();

	const counted = await latestInvoicesBefore(
		ops,
		subscriptionIds,
		subscriptionCurrencies,
		range.start,
		prices,
	);
	const invoicesInRange: Array<{
		id: string;
		subscriptionId: string;
		currency: string;
		periodStart: number;
	}> = [];
	for (const ids of chunks(subscriptionIds)) {
		const invoices = await findBulk(
			ops,
			"invoices",
			[
				{ field: "subscription_id", value: ids, operator: "in" },
				{ field: "status", value: COUNTED_INVOICE_STATUSES, operator: "in" },
				{
					field: "period_start",
					value: new Date(range.start * 1000),
					operator: "gte",
				},
				{
					field: "period_start",
					value: new Date(range.end * 1000),
					operator: "lte",
				},
			],
			INVOICE_FIELDS,
		);
		for (const invoice of invoices) {
			if (
				!invoice.subscription_id ||
				!invoice.period_start ||
				String(invoice.currency) !==
					subscriptionCurrencies.get(invoice.subscription_id)
			) {
				continue;
			}
			invoicesInRange.push({
				id: invoice.id,
				subscriptionId: invoice.subscription_id,
				currency: String(invoice.currency),
				periodStart: toSeconds(invoice.period_start)!,
			});
		}
	}
	const monthly = await monthlyForInvoices(
		ops,
		invoicesInRange.map((invoice) => invoice.id),
		prices,
	);
	for (const invoice of invoicesInRange) {
		const amount = monthly.get(invoice.id);
		if (amount === undefined) continue;
		counted.push({ ...invoice, monthly: amount });
	}

	const invoicesBySubscription = new Map<
		string,
		SubscriptionTimeline["invoices"]
	>();
	for (const { id, subscriptionId, periodStart, monthly } of counted) {
		const list = invoicesBySubscription.get(subscriptionId) ?? [];
		list.push({ id, periodStart, monthly });
		invoicesBySubscription.set(subscriptionId, list);
	}

	const inactiveBySubscription = await loadInactiveIntervals(
		ops,
		subscriptionIds,
		range.end,
	);

	return subscriptions.map((row) => {
		const inactive = inactiveBySubscription.get(row.id) ?? [];
		const pausedAt = toSeconds(row.paused_at);
		const isOpen = inactive.at(-1)?.to === null;
		if (
			row.status === SubscriptionStatus.PAUSED &&
			pausedAt !== null &&
			!isOpen
		) {
			inactive.push({ from: pausedAt, to: null });
		} else if (row.status === SubscriptionStatus.UNPAID && !isOpen) {
			inactive.push({ from: toSeconds(row.updated_at)!, to: null });
		}
		return {
			customerId: row.customer_id,
			currency: String(row.currency),
			createdAt: toSeconds(row.created_at)!,
			endedAt: toSeconds(row.ended_at),
			invoices: (invoicesBySubscription.get(row.id) ?? []).sort(
				(left, right) =>
					left.periodStart - right.periodStart || (left.id < right.id ? -1 : 1),
			),
			inactive,
		};
	});
};

const EMPTY_CUSTOMER_MRR: ReadonlyMap<string, number> = new Map();

const compareCurrency = (left: string, right: string) =>
	left < right ? -1 : left > right ? 1 : 0;

const rangeCurrencies = async (
	ops: AdapterOperations,
	range: Pick<ReportRange, "start" | "end">,
	input: {
		extras?: Iterable<string>;
		filterCurrency?: string | undefined;
		includeSubscriptions?: boolean;
	} = {},
): Promise<string[]> => {
	const found = new Set<string>(input.extras);
	const startDate = new Date(range.start * 1000);
	const endDate = new Date(range.end * 1000);

	const addFromCountBy = async (
		model: "ledger_entries" | "invoices" | "credit_notes",
		where: Where[],
	) => {
		for (const { key } of await ops.countBy(model, "currency", where)) {
			if (key !== null && key !== undefined && String(key) !== "") {
				found.add(String(key));
			}
		}
	};

	await addFromCountBy("ledger_entries", [
		{ field: "created_at", value: startDate, operator: "gte" },
		{ field: "created_at", value: endDate, operator: "lt" },
	]);
	await addFromCountBy("invoices", [
		{ field: "finalized_at", value: startDate, operator: "gte" },
		{ field: "finalized_at", value: endDate, operator: "lt" },
	]);
	await addFromCountBy("invoices", [
		{ field: "voided_at", value: startDate, operator: "gte" },
		{ field: "voided_at", value: endDate, operator: "lt" },
		{ field: "finalized_at", value: null, operator: "ne" },
	]);
	await addFromCountBy("invoices", [
		{ field: "marked_uncollectible_at", value: startDate, operator: "gte" },
		{ field: "marked_uncollectible_at", value: endDate, operator: "lt" },
	]);
	await addFromCountBy("credit_notes", [
		{ field: "created_at", value: startDate, operator: "gte" },
		{ field: "created_at", value: endDate, operator: "lt" },
	]);
	await addFromCountBy("credit_notes", [
		{ field: "voided_at", value: startDate, operator: "gte" },
		{ field: "voided_at", value: endDate, operator: "lt" },
	]);

	if (input.includeSubscriptions) {
		const subs = await findAll(
			ops,
			"subscriptions",
			[{ field: "created_at", value: endDate, operator: "lte" }],
			["id", "currency", "status", "ended_at"],
		);
		for (const row of subs) {
			if (NEVER_STARTED_STATUSES.has(row.status)) continue;
			const endedAt = toSeconds(row.ended_at);
			if (endedAt !== null && endedAt <= range.start) continue;
			found.add(String(row.currency));
		}
	}

	if (input.filterCurrency !== undefined) {
		return found.has(input.filterCurrency) ? [input.filterCurrency] : [];
	}
	return [...found].sort(compareCurrency);
};

const mrrByCustomerAt = (
	timelines: readonly SubscriptionTimeline[],
	at: number,
): Map<string, Map<string, number>> => {
	const totalsByCurrency = new Map<string, Map<string, MonthlyShare>>();
	for (const timeline of timelines) {
		if (
			timeline.createdAt > at ||
			(timeline.endedAt !== null && timeline.endedAt <= at) ||
			timeline.inactive.some(
				(interval) =>
					interval.from <= at && (interval.to === null || interval.to > at),
			)
		) {
			continue;
		}
		const current = timeline.invoices.findLast(
			(invoice) => invoice.periodStart <= at,
		);
		if (!current) continue;
		const totals =
			totalsByCurrency.get(timeline.currency) ??
			new Map<string, MonthlyShare>();
		totals.set(
			timeline.customerId,
			addShares(totals.get(timeline.customerId), current.monthly),
		);
		totalsByCurrency.set(timeline.currency, totals);
	}
	const rounded = new Map<string, Map<string, number>>();
	for (const [currency, totals] of totalsByCurrency) {
		const customers = new Map<string, number>();
		for (const [customerId, total] of totals)
			customers.set(customerId, roundMonthly(total));
		rounded.set(currency, customers);
	}
	return rounded;
};

const movementsByPeriod = async (
	adapter: DBAdapter,
	query: ReportRequest,
	nowSeconds: number,
): Promise<{
	range: ReportRange;
	rows: Array<ReportPeriod & { currency: string; movements: MrrMovements }>;
}> => {
	const range = resolveRange(query, nowSeconds);
	const ops = getAdapterOperations(adapter);
	const timelines = await loadSubscriptionTimelines(ops, range);
	const subscriptionCurrencies = new Set<string>();
	for (const timeline of timelines) {
		if (timeline.endedAt !== null && timeline.endedAt <= range.start) continue;
		subscriptionCurrencies.add(timeline.currency);
	}
	const currencies = await rangeCurrencies(ops, range, {
		extras: subscriptionCurrencies,
		filterCurrency: query.currency,
	});
	let before = mrrByCustomerAt(timelines, range.start);
	const rows: Array<
		ReportPeriod & { currency: string; movements: MrrMovements }
	> = [];
	for (const period of range.periods) {
		const after = mrrByCustomerAt(timelines, period.end);
		for (const currency of currencies) {
			rows.push({
				...period,
				currency,
				movements: mrrMovements(
					before.get(currency) ?? EMPTY_CUSTOMER_MRR,
					after.get(currency) ?? EMPTY_CUSTOMER_MRR,
				),
			});
		}
		before = after;
	}
	return { range, rows };
};

export const buildMrrReport = async (
	adapter: DBAdapter,
	query: ReportRequest,
	nowSeconds: number,
): Promise<MrrReportResponse> => {
	const { range, rows } = await movementsByPeriod(adapter, query, nowSeconds);
	return {
		object: "mrr_report",
		interval: range.interval,
		start: range.start,
		end: range.end,
		data: rows.map(({ start, end, currency, movements }) => ({
			period_start: start,
			period_end: end,
			currency,
			mrr: movements.mrr,
			arr: exactInteger(movements.mrr * 12),
			starting_mrr: movements.starting_mrr,
			new_mrr: movements.new_mrr,
			expansion_mrr: movements.expansion_mrr,
			contraction_mrr: movements.contraction_mrr,
			churned_mrr: movements.churned_mrr,
			net_new_mrr: movements.net_new_mrr,
			active_customers: movements.active_customers,
			new_customers: movements.new_customers,
		})),
	};
};

const rate = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

export const buildChurnReport = async (
	adapter: DBAdapter,
	query: ReportRequest,
	nowSeconds: number,
): Promise<ChurnReportResponse> => {
	const { range, rows } = await movementsByPeriod(adapter, query, nowSeconds);
	return {
		object: "churn_report",
		interval: range.interval,
		start: range.start,
		end: range.end,
		data: rows.map(({ start, end, currency, movements }) => ({
			period_start: start,
			period_end: end,
			currency,
			customers_at_start: movements.customers_at_start,
			churned_customers: movements.churned_customers,
			customer_churn_rate: rate(
				movements.churned_customers,
				movements.customers_at_start,
			),
			starting_mrr: movements.starting_mrr,
			churned_mrr: movements.churned_mrr,
			contraction_mrr: movements.contraction_mrr,
			expansion_mrr: movements.expansion_mrr,
			mrr_churn_rate: rate(movements.churned_mrr, movements.starting_mrr),
			net_mrr_churn_rate: rate(
				movements.churned_mrr +
					movements.contraction_mrr -
					movements.expansion_mrr,
				movements.starting_mrr,
			),
		})),
	};
};

type PeriodSums = Array<Map<string, number>>;

const sumsByPeriod = async (
	ops: AdapterOperations,
	range: ReportRange,
	input: {
		model: "ledger_entries" | "invoices" | "credit_notes";
		groupBy: string;
		field: string;
		at: string;
		where: Where[];
	},
): Promise<PeriodSums> => {
	const sums: PeriodSums = range.periods.map(() => new Map());
	const within = (start: number, end: number): Where[] => [
		...input.where,
		{ field: input.at, value: new Date(start * 1000), operator: "gte" },
		{ field: input.at, value: new Date(end * 1000), operator: "lt" },
	];
	const width = FIXED_PERIOD_SECONDS[range.interval];
	if (width === undefined) {
		for (const [index, period] of range.periods.entries()) {
			for (const { key, sum } of await ops.sumBy(
				input.model,
				input.groupBy,
				input.field,
				within(period.start, period.end),
			)) {
				sums[index]!.set(String(key), exactInteger(sum));
			}
		}
		return sums;
	}
	const rows = await ops.sumByBucket(
		input.model,
		input.groupBy,
		input.field,
		{ field: input.at, origin: range.start, width },
		within(range.start, range.end),
	);
	for (const { key, bucket, sum } of rows) {
		sums[bucket]?.set(String(key), exactInteger(sum));
	}
	return sums;
};

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIRECT_VAT_INVOICE_SOURCES: ReadonlySet<string> = new Set([
	"invoice",
	"invoice_tax_point",
	"invoice_void",
	"vat_bad_debt_relief",
]);
const ACCRUAL_ONLY_VAT_SOURCES: ReadonlySet<string> = new Set([
	"invoice_tax_point",
	"vat_bad_debt_relief",
]);
const CREDIT_NOTE_VOID_SUFFIX = ":void";

const vatDueByPeriodAndBasis = async (
	ops: AdapterOperations,
	range: ReportRange,
	filterCurrency?: string,
): Promise<Array<Map<string, { cash: number; accrual: number }>>> => {
	const totals = range.periods.map(
		() => new Map<string, { cash: number; accrual: number }>(),
	);
	const where: Where[] = [
		{ field: "account", value: LedgerAccount.VAT_PAYABLE },
		{
			field: "created_at",
			value: new Date(range.start * 1000),
			operator: "gte",
		},
		{ field: "created_at", value: new Date(range.end * 1000), operator: "lt" },
	];
	if (filterCurrency !== undefined) {
		where.push({ field: "currency", value: filterCurrency });
	}
	const entries = await findAll(ops, "ledger_entries", where);
	if (entries.length === 0) return totals;

	const intentIds: string[] = [];
	const balanceIds: string[] = [];
	const creditNoteIds: string[] = [];
	const refundIds: string[] = [];
	for (const entry of entries) {
		const sourceType = String(entry.source_type);
		const sourceId = String(entry.source_id);
		if (sourceType === "payment_intent") intentIds.push(sourceId);
		else if (sourceType === "customer_balance_transaction") {
			balanceIds.push(sourceId);
		} else if (sourceType === "credit_note") {
			creditNoteIds.push(
				sourceId.endsWith(CREDIT_NOTE_VOID_SUFFIX)
					? sourceId.slice(0, -CREDIT_NOTE_VOID_SUFFIX.length)
					: sourceId,
			);
		} else if (sourceType === "refund") {
			refundIds.push(sourceId);
		}
	}

	const loadOwners = async (
		model: "payment_intents" | "customer_balance_transactions" | "credit_notes",
		rawIds: readonly string[],
	): Promise<Map<string, string>> => {
		const ids = [...new Set(rawIds)].filter((id) => UUID_PATTERN.test(id));
		const map = new Map<string, string>();
		for (const batch of chunks(ids)) {
			const rows = await ops.findMany(
				model,
				[{ field: "id", value: batch, operator: "in" }],
				{ limit: batch.length, select: ["id", "invoice_id"] },
			);
			for (const row of rows) {
				if (row.invoice_id) map.set(String(row.id), String(row.invoice_id));
			}
		}
		return map;
	};

	const refundToIntent = new Map<string, string>();
	const validRefundIds = [...new Set(refundIds)].filter((id) =>
		UUID_PATTERN.test(id),
	);
	for (const batch of chunks(validRefundIds)) {
		const rows = await ops.findMany(
			"refunds",
			[{ field: "id", value: batch, operator: "in" }],
			{ limit: batch.length, select: ["id", "payment_intent_id"] },
		);
		for (const row of rows) {
			if (row.payment_intent_id) {
				refundToIntent.set(String(row.id), String(row.payment_intent_id));
			}
		}
	}

	const [intentOwners, balanceOwners, creditNoteOwners] = await Promise.all([
		loadOwners("payment_intents", [...intentIds, ...refundToIntent.values()]),
		loadOwners("customer_balance_transactions", balanceIds),
		loadOwners("credit_notes", creditNoteIds),
	]);

	const entryInvoiceIds: Array<string | null> = entries.map((entry) => {
		const sourceType = String(entry.source_type);
		const sourceId = String(entry.source_id);
		if (DIRECT_VAT_INVOICE_SOURCES.has(sourceType)) {
			return UUID_PATTERN.test(sourceId) ? sourceId : null;
		}
		if (sourceType === "payment_intent") {
			return intentOwners.get(sourceId) ?? null;
		}
		if (sourceType === "customer_balance_transaction") {
			return balanceOwners.get(sourceId) ?? null;
		}
		if (sourceType === "credit_note") {
			const noteId = sourceId.endsWith(CREDIT_NOTE_VOID_SUFFIX)
				? sourceId.slice(0, -CREDIT_NOTE_VOID_SUFFIX.length)
				: sourceId;
			return creditNoteOwners.get(noteId) ?? null;
		}
		if (sourceType === "refund") {
			const intentId = refundToIntent.get(sourceId);
			return intentId ? (intentOwners.get(intentId) ?? null) : null;
		}
		return null;
	});

	const invoiceIds = [
		...new Set(
			entryInvoiceIds.filter(
				(id): id is string => id !== null && UUID_PATTERN.test(id),
			),
		),
	];
	const invoiceBasis = new Map<string, VatBasis | null>();
	for (const batch of chunks(invoiceIds)) {
		const rows = await ops.findMany(
			"invoices",
			[{ field: "id", value: batch, operator: "in" }],
			{ limit: batch.length, select: ["id", "vat_basis"] },
		);
		for (const row of rows) {
			invoiceBasis.set(String(row.id), parseVatBasis(row.vat_basis));
		}
	}

	const periodIndexFor = (seconds: number): number => {
		let lo = 0;
		let hi = range.periods.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const period = range.periods[mid]!;
			if (seconds < period.start) hi = mid - 1;
			else if (seconds >= period.end) lo = mid + 1;
			else return mid;
		}
		return -1;
	};

	for (let i = 0; i < entries.length; i += 1) {
		const entry = entries[i]!;
		const sec = entry.created_at.getTime() / 1000;
		const index = periodIndexFor(sec);
		if (index === -1) continue;
		const invoiceId = entryInvoiceIds[i] ?? null;
		const basis: VatBasis =
			(invoiceId ? invoiceBasis.get(invoiceId) : null) ??
			(ACCRUAL_ONLY_VAT_SOURCES.has(String(entry.source_type))
				? "accrual"
				: "cash");
		const signed =
			entry.direction === LedgerDirection.CREDIT
				? exactInteger(entry.amount)
				: -exactInteger(entry.amount);
		const entryCurrency = String(entry.currency);
		const periodMap = totals[index]!;
		const bucket = periodMap.get(entryCurrency) ?? { cash: 0, accrual: 0 };
		bucket[basis] = exactInteger(bucket[basis] + signed);
		periodMap.set(entryCurrency, bucket);
	}
	return totals;
};

export const buildRevenueReport = async (
	adapter: DBAdapter,
	query: ReportRequest,
	nowSeconds: number,
): Promise<RevenueReportResponse> => {
	const range = resolveRange(query, nowSeconds);
	const ops = getAdapterOperations(adapter);
	const currencies = await rangeCurrencies(ops, range, {
		filterCurrency: query.currency,
		includeSubscriptions: true,
	});
	if (currencies.length === 0) {
		return {
			object: "revenue_report",
			interval: range.interval,
			start: range.start,
			end: range.end,
			data: [],
		};
	}
	const debitsByCurrency = new Map<string, PeriodSums>();
	const creditsByCurrency = new Map<string, PeriodSums>();
	for (const currency of currencies) {
		debitsByCurrency.set(
			currency,
			await sumsByPeriod(ops, range, {
				model: "ledger_entries",
				groupBy: "account",
				field: "amount",
				at: "created_at",
				where: [
					{ field: "direction", value: LedgerDirection.DEBIT },
					{ field: "currency", value: currency },
				],
			}),
		);
		creditsByCurrency.set(
			currency,
			await sumsByPeriod(ops, range, {
				model: "ledger_entries",
				groupBy: "account",
				field: "amount",
				at: "created_at",
				where: [
					{ field: "direction", value: LedgerDirection.CREDIT },
					{ field: "currency", value: currency },
				],
			}),
		);
	}
	const vatDue = await vatDueByPeriodAndBasis(ops, range, query.currency);
	const currencyFilter: Where[] =
		query.currency !== undefined
			? [{ field: "currency", value: query.currency }]
			: [];
	const invoiced = await sumsByPeriod(ops, range, {
		model: "invoices",
		groupBy: "currency",
		field: "total",
		at: "finalized_at",
		where: currencyFilter,
	});
	const voidedTotals = await sumsByPeriod(ops, range, {
		model: "invoices",
		groupBy: "currency",
		field: "total",
		at: "voided_at",
		where: [
			{ field: "finalized_at", value: null, operator: "ne" },
			...currencyFilter,
		],
	});
	const voidedCredited = await sumsByPeriod(ops, range, {
		model: "invoices",
		groupBy: "currency",
		field: "amount_credited",
		at: "voided_at",
		where: [
			{ field: "finalized_at", value: null, operator: "ne" },
			...currencyFilter,
		],
	});
	const creditNotesIssued = await sumsByPeriod(ops, range, {
		model: "credit_notes",
		groupBy: "currency",
		field: "amount",
		at: "created_at",
		where: currencyFilter,
	});
	const creditNotesVoided = await sumsByPeriod(ops, range, {
		model: "credit_notes",
		groupBy: "currency",
		field: "amount",
		at: "voided_at",
		where: currencyFilter,
	});
	const uncollectible = await sumsByPeriod(ops, range, {
		model: "invoices",
		groupBy: "currency",
		field: "amount_due",
		at: "marked_uncollectible_at",
		where: currencyFilter,
	});
	const data: RevenueReportResponse["data"] = [];
	for (const [index, period] of range.periods.entries()) {
		for (const currency of currencies) {
			const debits = debitsByCurrency.get(currency)?.[index];
			const credits = creditsByCurrency.get(currency)?.[index];
			const debit = (account: LedgerAccount) => debits?.get(account) ?? 0;
			const credit = (account: LedgerAccount) => credits?.get(account) ?? 0;
			const net = (account: LedgerAccount) => credit(account) - debit(account);
			const periodInvoiced = invoiced[index]?.get(currency) ?? 0;
			const periodVoided =
				(voidedTotals[index]?.get(currency) ?? 0) -
				(voidedCredited[index]?.get(currency) ?? 0);
			const creditNotes =
				(creditNotesIssued[index]?.get(currency) ?? 0) -
				(creditNotesVoided[index]?.get(currency) ?? 0);
			const vatCollected = net(LedgerAccount.VAT_PAYABLE);
			const periodVat = vatDue[index]?.get(currency) ?? { cash: 0, accrual: 0 };
			data.push({
				period_start: period.start,
				period_end: period.end,
				currency,
				payments_collected: debit(LedgerAccount.PROVIDER_CLEARING),
				refunded: credit(LedgerAccount.PROVIDER_CLEARING),
				net_revenue: net(LedgerAccount.REVENUE),
				vat_collected: vatCollected,
				vat_due: exactInteger(periodVat.cash + periodVat.accrual),
				vat_due_cash: periodVat.cash,
				vat_due_accrual: periodVat.accrual,
				rounding_differences: net(LedgerAccount.ROUNDING_DIFFERENCES),
				invoiced: periodInvoiced,
				voided: periodVoided,
				credit_notes: creditNotes,
				net_invoiced: exactInteger(periodInvoiced - periodVoided - creditNotes),
				uncollectible: uncollectible[index]?.get(currency) ?? 0,
			});
		}
	}
	return {
		object: "revenue_report",
		interval: range.interval,
		start: range.start,
		end: range.end,
		data,
	};
};

const LINE_BATCH = 500;

export const buildUsageRevenueReport = async (
	adapter: DBAdapter,
	query: ReportRequest,
	nowSeconds: number,
): Promise<UsageRevenueReportResponse> => {
	const range = resolveRange(query, nowSeconds);
	const ops = getAdapterOperations(adapter);
	const first = range.periods[0];
	const last = range.periods.at(-1);
	if (!first || !last) {
		return {
			object: "usage_revenue_report",
			interval: range.interval,
			start: range.start,
			end: range.end,
			data: [],
		};
	}
	const invoiceWhere: Where[] = [
		{ field: "status", value: COUNTED_INVOICE_STATUSES, operator: "in" },
		{
			field: "finalized_at",
			value: new Date(first.start * 1000),
			operator: "gte",
		},
		{
			field: "finalized_at",
			value: new Date(last.end * 1000),
			operator: "lt",
		},
	];
	if (query.currency !== undefined) {
		invoiceWhere.push({ field: "currency", value: query.currency });
	}
	const invoices = await findBulk(ops, "invoices", invoiceWhere, [
		"id",
		"currency",
		"finalized_at",
	]);
	const periodOf = (finalizedAt: Date) => {
		const at = finalizedAt.getTime() / 1000;
		let low = 0;
		let high = range.periods.length - 1;
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if ((range.periods[middle]?.start ?? Infinity) <= at) low = middle;
			else high = middle - 1;
		}
		return low;
	};
	const groupOf = new Map<string, { period: number; currency: string }>();
	for (const invoice of invoices) {
		if (!invoice.finalized_at) continue;
		groupOf.set(invoice.id, {
			period: periodOf(invoice.finalized_at),
			currency: String(invoice.currency),
		});
	}
	const totals = new Map<
		string,
		{
			period: number;
			currency: string;
			meterId: string;
			units: number;
			amount: number;
		}
	>();
	const invoiceIds = [...groupOf.keys()];
	for (let at = 0; at < invoiceIds.length; at += LINE_BATCH) {
		const lines = await findBulk(
			ops,
			"invoice_line_items",
			[
				{
					field: "invoice_id",
					value: invoiceIds.slice(at, at + LINE_BATCH),
					operator: "in",
				},
				{ field: "meter_id", value: null, operator: "ne" },
			],
			["invoice_id", "meter_id", "quantity", "amount"],
		);
		for (const line of lines) {
			const group = groupOf.get(line.invoice_id);
			if (!group || line.meter_id === null) continue;
			const key = `${group.period}:${group.currency}:${line.meter_id}`;
			const total = totals.get(key) ?? {
				...group,
				meterId: line.meter_id,
				units: 0,
				amount: 0,
			};
			total.units = exactInteger(total.units + exactInteger(line.quantity));
			total.amount = exactInteger(total.amount + exactInteger(line.amount));
			totals.set(key, total);
		}
	}
	const meterIds = [
		...new Set([...totals.values()].map((total) => total.meterId)),
	];
	const names = new Map(
		(meterIds.length === 0
			? []
			: await ops.findMany(
					"meters",
					[{ field: "id", value: meterIds, operator: "in" }],
					{ limit: meterIds.length },
				)
		).map((meter) => [meter.id, meter.name]),
	);
	const data: UsageRevenueReportResponse["data"] = [...totals.values()]
		.sort(
			(left, right) =>
				left.period - right.period ||
				compareCurrency(left.currency, right.currency) ||
				(left.meterId < right.meterId
					? -1
					: left.meterId > right.meterId
						? 1
						: 0),
		)
		.flatMap((total) => {
			const period = range.periods[total.period];
			return period
				? [
						{
							period_start: period.start,
							period_end: period.end,
							currency: total.currency,
							meter_id: addPrefix("meters", total.meterId),
							meter_name: names.get(total.meterId) ?? null,
							billed_units: total.units,
							billed_amount: total.amount,
						},
					]
				: [];
		});
	return {
		object: "usage_revenue_report",
		interval: range.interval,
		start: range.start,
		end: range.end,
		data,
	};
};
