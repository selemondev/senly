import type {
	InvoiceFull,
	InvoiceStatus,
	InvoiceSummary,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";

/** Paid date for a paid invoice, due date for an unpaid one, null for a void one. */
export const dueOrPaid = (
	invoice: Pick<InvoiceSummary, "status" | "paidAt" | "dueDate">,
): { prefix: "Paid" | "Due"; at: string } | null => {
	if (invoice.status === "PAID") {
		return invoice.paidAt === null
			? null
			: { prefix: "Paid", at: invoice.paidAt };
	}
	if (invoice.status === "VOID" || invoice.dueDate === null) return null;
	return { prefix: "Due", at: invoice.dueDate };
};

/** A paid or void invoice has nothing left to collect. */
export const showsAmountDue = (status: InvoiceStatus): boolean =>
	status !== "PAID" && status !== "VOID";

export type TotalsRow = {
	label: string;
	value: string;
	/** Marks the amount due, or the total when nothing is due. */
	emphasis: boolean;
	/** Draws a rule above the row; set on the total. */
	rule: boolean;
};

/** An invoice's totals, zero adjustments left out, one row emphasised. */
export const invoiceTotalsRows = (
	invoice: Pick<
		InvoiceFull,
		| "status"
		| "subtotal"
		| "tax"
		| "discount"
		| "total"
		| "amountPaid"
		| "amountDue"
		| "currency"
	>,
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
	if (invoice.amountPaid !== 0) {
		rows.push({
			label: "Amount paid",
			value: money(invoice.amountPaid),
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
