export type InvoiceStatus =
	| "draft"
	| "open"
	| "paid"
	| "overdue"
	| "uncollectible"
	| "void";

export type InvoiceSummary<Node = string> = {
	id: string;
	number: string;
	date: string;
	dueDate?: string;
	amount: Node;
	status: InvoiceStatus;
};

export type InvoiceLine<Node = string> = {
	label: string;
	quantity?: number;
	amount: Node;
};

export type InvoiceDocument<Node = string> = {
	number: string;
	status: InvoiceStatus;
	issuedOn: string;
	dueOn?: string;
	billedTo: { name: string; email?: string };
	lines: InvoiceLine<Node>[];
	subtotal?: Node;
	discount?: { label: string; amount: Node };
	total: Node;
	amountDue: Node;
};

export type InvoiceListLabels = {
	caption: string;
	number: string;
	dueDate: string;
	amount: string;
	status: string;
	view: string;
};

export type InvoiceDetailLabels = {
	title: string;
	issued: string;
	due: string;
	billedTo: string;
	description: string;
	quantity: string;
	amount: string;
	subtotal: string;
	total: string;
	amountDue: string;
	download: string;
};

export const defaultInvoiceStatusLabels: Record<InvoiceStatus, string> = {
	draft: "Draft",
	open: "Open",
	paid: "Paid",
	overdue: "Overdue",
	uncollectible: "Uncollectible",
	void: "Void",
};

export const defaultInvoiceListLabels: InvoiceListLabels = {
	caption: "Invoices",
	number: "Invoice",
	dueDate: "Due",
	amount: "Amount",
	status: "Status",
	view: "View invoice {number}",
};

export const defaultInvoiceDetailLabels: InvoiceDetailLabels = {
	title: "Invoice",
	issued: "Issued",
	due: "Due",
	billedTo: "Billed to",
	description: "Description",
	quantity: "Qty",
	amount: "Amount",
	subtotal: "Subtotal",
	total: "Total",
	amountDue: "Amount due",
	download: "Download PDF",
};

export const INVOICE_DEFAULTS = {
	emptyLabel: "No invoices yet",
	payLabel: "Pay invoice",
} as const;

export function invoiceStatusLabel(
	status: InvoiceStatus,
	labels?: Partial<Record<InvoiceStatus, string>>,
): string {
	return labels?.[status] ?? defaultInvoiceStatusLabels[status];
}

export function invoiceViewLabel(
	labels: InvoiceListLabels,
	number: string,
): string {
	return labels.view.replace("{number}", number);
}

/** Only open and overdue invoices can be paid. */
export function isInvoicePayable(status: InvoiceStatus): boolean {
	return status === "open" || status === "overdue";
}

export function invoiceHasQuantities<Node>(
	lines: readonly InvoiceLine<Node>[],
): boolean {
	return lines.some((line) => line.quantity !== undefined);
}
