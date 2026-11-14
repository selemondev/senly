import { PaymentIntentStatus } from "@senly/shared";

import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import { stkReceiptNumber } from "@/core/payments/stk-receipt";
import type { InvoiceResponse, PaymentIntentResponse } from "@/core/schemas";
import type { InvoiceSeller } from "@/core/types/init";

import {
	BODY,
	BOTTOM,
	DESCRIPTION_WIDTH,
	date,
	LEFT,
	META_LEFT,
	money,
	PAGE_NUMBER_Y,
	QTY_RIGHT,
	RIGHT,
	ROW,
	SMALL,
	TOP,
	TOTALS_LEFT,
	UNIT_RIGHT,
	wrap,
} from "./document-layout";
import {
	buildPdf,
	type PdfDocument,
	type PdfFont,
	type PdfOperation,
	textWidth,
} from "./pdf";

export type InvoiceDocumentPayment = {
	receiptNumber: string | null;
	amount: number;
	paidAt: number | null;
};

export type InvoiceDocumentKind = "invoice" | "receipt";

export type InvoiceDocumentInput = {
	kind: InvoiceDocumentKind;
	seller: InvoiceSeller;
	invoice: InvoiceResponse;
	payments: readonly InvoiceDocumentPayment[];
	timeZone: string;
};

const STATUS_LABEL: Record<InvoiceResponse["status"], string> = {
	DRAFT: "Draft",
	OPEN: "Open",
	PAID: "Paid",
	VOID: "Void",
	UNCOLLECTIBLE: "Uncollectible",
};

export const layoutInvoiceDocument = (
	input: InvoiceDocumentInput,
): PdfDocument => {
	const { invoice, seller, kind, timeZone } = input;
	const number = finalizedInvoiceNumber(invoice);
	const heading = kind === "receipt" ? "Receipt" : "Invoice";
	const title = `${heading} ${number}`;
	const paidByPayments = invoice.amount_paid - invoice.balance_applied;
	const pages: PdfOperation[][] = [];
	let ops: PdfOperation[] = [];
	let y = TOP;

	const text = (
		value: string,
		x: number,
		size = BODY,
		font: PdfFont = "regular",
	) => ops.push({ kind: "text", x, y, size, font, text: value });
	const right = (
		value: string,
		edge: number,
		size = BODY,
		font: PdfFont = "regular",
	) => text(value, edge - textWidth(value, size, font), size, font);
	const rule = () =>
		ops.push({ kind: "line", x1: LEFT, y1: y, x2: RIGHT, y2: y });

	const tableHeader = () => {
		text("Description", LEFT, SMALL, "bold");
		right("Qty", QTY_RIGHT, SMALL, "bold");
		right("Unit price", UNIT_RIGHT, SMALL, "bold");
		right("Amount", RIGHT, SMALL, "bold");
		y -= 6;
		rule();
		y -= ROW;
	};

	const newPage = (repeatTableHeader: boolean) => {
		pages.push(ops);
		ops = [];
		y = TOP;
		text(title, LEFT, SMALL, "bold");
		y -= 2 * ROW;
		if (repeatTableHeader) tableHeader();
	};

	const ensure = (height: number, repeatTableHeader = false) => {
		if (y - height < BOTTOM) newPage(repeatTableHeader);
	};

	text(seller.name, LEFT, 16, "bold");
	right(heading, RIGHT, 20, "bold");
	const headerTop = y;

	y -= 20;
	const sellerLines = [
		...(seller.address ?? []),
		...(seller.taxPin ? [`PIN ${seller.taxPin}`] : []),
		...(seller.email ? [seller.email] : []),
		...(seller.phone ? [seller.phone] : []),
	];
	for (const line of sellerLines) {
		text(line, LEFT, SMALL);
		y -= 12;
	}
	const sellerBottom = y;

	y = headerTop - 32;
	const meta: [string, string][] = [
		["Invoice number", number],
		[
			"Date of issue",
			date(invoice.finalized_at ?? invoice.created_at, timeZone),
		],
	];
	if (kind === "invoice" && invoice.due_date !== null) {
		meta.push(["Due date", date(invoice.due_date, timeZone)]);
	}
	if (invoice.paid_at !== null)
		meta.push(["Date paid", date(invoice.paid_at, timeZone)]);
	if (kind === "invoice" && invoice.status !== "OPEN") {
		meta.push(["Status", STATUS_LABEL[invoice.status] ?? invoice.status]);
	}
	for (const [label, value] of meta) {
		text(label, META_LEFT, SMALL);
		right(value, RIGHT, SMALL, "bold");
		y -= 12;
	}

	y = Math.min(sellerBottom, y) - 18;
	text("Bill to", LEFT, SMALL, "bold");
	y -= 13;
	const buyerLines = (
		kind === "receipt"
			? [
					invoice.customer_name,
					invoice.customer_phone
						? maskPhoneNumber(invoice.customer_phone)
						: null,
				]
			: [invoice.customer_name, invoice.customer_email, invoice.customer_phone]
	).filter((line): line is string => Boolean(line));
	for (const line of buyerLines) {
		text(line, LEFT, BODY);
		y -= 13;
	}

	y -= 14;
	if (kind === "receipt") {
		text(
			`${money(invoice.amount_paid)} paid${invoice.paid_at === null ? "" : ` on ${date(invoice.paid_at, timeZone)}`}`,
			LEFT,
			13,
			"bold",
		);
		y -= 28;
	} else if (invoice.status === "OPEN" || invoice.status === "UNCOLLECTIBLE") {
		text(
			`${money(invoice.amount_due)} due${invoice.due_date === null ? "" : ` ${date(invoice.due_date, timeZone)}`}`,
			LEFT,
			13,
			"bold",
		);
		y -= 28;
	}

	tableHeader();
	for (const line of invoice.lines) {
		const rows = wrap(line.description, DESCRIPTION_WIDTH, BODY, "regular");
		const period =
			line.period.start !== null && line.period.end !== null
				? `${date(line.period.start, timeZone)} \u2013 ${date(line.period.end, timeZone)}`
				: null;
		ensure(rows.length * ROW + (period ? 12 : 0), true);
		right(String(line.quantity), QTY_RIGHT);
		right(money(line.unit_amount), UNIT_RIGHT);
		right(money(line.amount), RIGHT);
		for (const row of rows) {
			text(row, LEFT);
			y -= ROW;
		}
		if (period) {
			y += 2;
			text(period, LEFT, 7.5);
			y -= 12;
		}
	}
	y += ROW - 6;
	rule();
	y -= ROW + 2;

	const totals: [string, string, PdfFont][] = [
		["Subtotal", money(invoice.subtotal), "regular"],
	];
	if (invoice.discount > 0) {
		totals.push(["Discount", money(-invoice.discount), "regular"]);
	}
	if (invoice.tax > 0) totals.push(["Tax", money(invoice.tax), "regular"]);
	totals.push(["Total", money(invoice.total), "bold"]);
	if (invoice.balance_applied > 0) {
		totals.push([
			"Customer balance applied",
			money(-invoice.balance_applied),
			"regular",
		]);
	}
	if (kind === "receipt") {
		totals.push(["Amount paid", money(paidByPayments), "bold"]);
	} else {
		if (paidByPayments > 0) {
			totals.push(["Amount paid", money(-paidByPayments), "regular"]);
		}
		totals.push(["Amount due", money(invoice.amount_due), "bold"]);
	}
	for (const [label, value, font] of totals) {
		ensure(ROW);
		text(label, TOTALS_LEFT, BODY, font);
		right(value, RIGHT, BODY, font);
		y -= ROW + 2;
	}

	if (input.payments.length > 0) {
		y -= 12;
		ensure(2 * ROW);
		text("Payments", LEFT, SMALL, "bold");
		y -= 6;
		rule();
		y -= ROW;
		for (const payment of input.payments) {
			ensure(ROW);
			text(
				payment.receiptNumber ? `M-PESA ${payment.receiptNumber}` : "M-PESA",
				LEFT,
			);
			if (payment.paidAt !== null)
				text(date(payment.paidAt, timeZone), TOTALS_LEFT);
			right(money(payment.amount), RIGHT);
			y -= ROW;
		}
	}

	if (invoice.description) {
		y -= 12;
		const rows = wrap(invoice.description, RIGHT - LEFT, BODY, "regular");
		ensure(ROW + rows.length * ROW);
		text("Memo", LEFT, SMALL, "bold");
		y -= ROW;
		for (const row of rows) {
			ensure(ROW);
			text(row, LEFT);
			y -= ROW;
		}
	}

	pages.push(ops);
	if (pages.length > 1) {
		for (const [index, page] of pages.entries()) {
			const label = `Page ${index + 1} of ${pages.length}`;
			page.push({
				kind: "text",
				x: RIGHT - textWidth(label, SMALL, "regular"),
				y: PAGE_NUMBER_Y,
				size: SMALL,
				font: "regular",
				text: label,
			});
		}
	}
	return { title, pages };
};

export const invoiceDocumentPayments = (
	intents: readonly PaymentIntentResponse[],
): InvoiceDocumentPayment[] =>
	intents
		.filter((intent) => intent.status === PaymentIntentStatus.SUCCEEDED)
		.sort((a, b) => (a.completed_at ?? 0) - (b.completed_at ?? 0))
		.map((intent) => ({
			receiptNumber: stkReceiptNumber(intent),
			amount: intent.amount,
			paidAt: intent.completed_at,
		}));

export const renderInvoiceDocument = (
	input: InvoiceDocumentInput,
): Uint8Array<ArrayBuffer> => buildPdf(layoutInvoiceDocument(input));
