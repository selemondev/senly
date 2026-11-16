import type {
	InvoiceCollection,
	InvoiceFull,
	InvoiceStatus,
	InvoiceSummary,
} from "../../../../src/lanes/domain/contract";
import {
	formatListTime,
	formatMoney,
	isPastDue,
} from "../../lib/domain-format";

const COUNT = new Intl.NumberFormat("en-US");

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
	DRAFT: "Draft",
	OPEN: "Open",
	PAID: "Paid",
	VOID: "Void",
	UNCOLLECTIBLE: "Uncollectible",
};

const zonedFormats = new Map<string, Intl.DateTimeFormat | null>();

const zonedFormat = (
	zone: string,
	withYear: boolean,
): Intl.DateTimeFormat | null => {
	const key = `${zone}|${withYear}`;
	const cached = zonedFormats.get(key);
	if (cached !== undefined) return cached;
	let format: Intl.DateTimeFormat | null;
	try {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			year: withYear ? "numeric" : undefined,
			month: "short",
			day: "numeric",
			hour: "numeric",
			minute: "2-digit",
			timeZoneName: "short",
		});
	} catch {
		format = null;
	}
	zonedFormats.set(key, format);
	return format;
};

export const formatZonedTime = (
	iso: string,
	zone: string,
	now: Date = new Date(),
): string => {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	const format = zonedFormat(
		zone,
		at.getUTCFullYear() !== now.getUTCFullYear(),
	);
	return format === null
		? `${formatListTime(iso, now)} ${zone}`
		: format.format(at);
};

export const invoiceNumberLabel = (invoice: {
	number: string | null;
}): string => invoice.number ?? "Draft";

export const attemptOf = (attempt: number, maxAttempts: number): string =>
	`${COUNT.format(attempt)} of ${COUNT.format(maxAttempts)}`;

export const nextAttempt = (
	collection: Pick<InvoiceCollection, "attemptCount" | "maxAttempts">,
): number => Math.min(collection.attemptCount + 1, collection.maxAttempts);

const AWAITS_PAYMENT: Readonly<Record<InvoiceStatus, boolean>> = {
	DRAFT: true,
	OPEN: true,
	PAID: false,
	VOID: false,
	UNCOLLECTIBLE: false,
};

export const invoiceAwaitsPayment = (status: InvoiceStatus): boolean =>
	AWAITS_PAYMENT[status];

export const invoiceDueDate = (
	invoice: Pick<InvoiceSummary, "status" | "dueDate">,
): string | null =>
	invoiceAwaitsPayment(invoice.status) ? invoice.dueDate : null;

export const invoicePastDue = (
	invoice: Pick<InvoiceSummary, "status" | "dueDate">,
	now: Date,
): boolean => invoice.status === "OPEN" && isPastDue(invoice.dueDate, now);

export const dueOrPaid = (
	invoice: Pick<InvoiceSummary, "status" | "paidAt" | "dueDate">,
): { prefix: "Paid" | "Due"; at: string } | null => {
	if (invoice.status === "PAID") {
		return invoice.paidAt === null
			? null
			: { prefix: "Paid", at: invoice.paidAt };
	}
	const due = invoiceDueDate(invoice);
	return due === null ? null : { prefix: "Due", at: due };
};

export const showsAmountDue = (status: InvoiceStatus): boolean =>
	status !== "PAID" && status !== "VOID";

export type TotalsRow = {
	label: string;
	value: string;
	emphasis: boolean;
	rule: boolean;
};

export const invoiceTotalsRows = (
	invoice: Pick<
		InvoiceFull,
		| "status"
		| "subtotal"
		| "tax"
		| "discount"
		| "total"
		| "amountPaid"
		| "balanceApplied"
		| "amountDue"
		| "currency"
	> &
		Partial<Pick<InvoiceFull, "amountCredited">>,
): TotalsRow[] => {
	const money = (minor: number): string => formatMoney(minor, invoice.currency);
	const dueShown = showsAmountDue(invoice.status);
	const dueStressed = dueShown && invoice.amountDue > 0;
	const rows: TotalsRow[] = [
		{
			label: "Subtotal",
			value: money(invoice.subtotal),
			emphasis: false,
			rule: false,
		},
		{ label: "VAT", value: money(invoice.tax), emphasis: false, rule: false },
	];
	if (invoice.discount !== 0) {
		rows.push({
			label: "Discount",
			value: `\u2212${money(invoice.discount)}`,
			emphasis: false,
			rule: false,
		});
	}
	rows.push({
		label: "Total",
		value: money(invoice.total),
		emphasis: !dueStressed,
		rule: true,
	});
	if (invoice.amountCredited !== undefined && invoice.amountCredited !== 0) {
		rows.push({
			label: "Amount credited",
			value: `\u2212${money(invoice.amountCredited)}`,
			emphasis: false,
			rule: false,
		});
	}
	if (invoice.amountPaid !== 0) {
		rows.push({
			label: "Amount paid",
			value:
				invoice.balanceApplied === 0
					? money(invoice.amountPaid)
					: `${money(invoice.amountPaid)}, ${money(invoice.balanceApplied)} from balance`,
			emphasis: false,
			rule: false,
		});
	}
	if (dueShown) {
		rows.push({
			label: "Amount due",
			value: money(invoice.amountDue),
			emphasis: dueStressed,
			rule: false,
		});
	}
	return rows;
};
