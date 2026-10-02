import type {
	InvoiceStatus,
	InvoiceSummary,
} from "../../../../src/lanes/domain/contract";

/**
 * The one date worth a column: when a paid invoice was paid, or when an
 * unpaid one falls due. A void invoice has neither.
 */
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
