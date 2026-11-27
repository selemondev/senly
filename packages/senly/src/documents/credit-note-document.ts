import { CreditNoteStatus } from "@senly/shared";

import {
	CREDIT_NOTE_OUTCOME_LABEL,
	CREDIT_NOTE_REASON_LABEL,
} from "@/core/credit-notes/labels";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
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
	RIGHT,
	ROW,
	SMALL,
	TOP,
	TOTALS_LEFT,
	wrap,
} from "./document-layout";
import {
	buildPdf,
	type PdfDocument,
	type PdfFont,
	type PdfOperation,
	textWidth,
} from "./pdf";

export type CreditNoteDocumentInput = {
	audience: "merchant" | "customer";
	seller: InvoiceSeller;
	creditNote: CreditNoteResponse;
	invoice: InvoiceResponse;
	timeZone: string;
};

export const layoutCreditNoteDocument = (
	input: CreditNoteDocumentInput,
): PdfDocument => {
	const { audience, creditNote, invoice, seller, timeZone } = input;
	const invoiceNumber = finalizedInvoiceNumber(invoice);
	const title = `Credit note ${creditNote.number}`;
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
	right("Credit note", RIGHT, 20, "bold");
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
		["Credit note number", creditNote.number],
		["Date of issue", date(creditNote.created_at, timeZone)],
		["Invoice number", invoiceNumber],
		["Reason", CREDIT_NOTE_REASON_LABEL[creditNote.reason]],
	];
	if (creditNote.status === CreditNoteStatus.VOID)
		meta.push(["Status", "Void"]);
	for (const [label, value] of meta) {
		text(label, META_LEFT, SMALL);
		right(value, RIGHT, SMALL, "bold");
		y -= 12;
	}

	y = Math.min(sellerBottom, y) - 18;
	text("Credit to", LEFT, SMALL, "bold");
	y -= 13;
	const buyerLines = (
		audience === "customer"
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
	const currency = creditNote.currency ?? invoice.currency;
	text(`${money(creditNote.amount, currency)} credited`, LEFT, 13, "bold");
	y -= 28;

	tableHeader();
	const lines =
		creditNote.lines.length > 0
			? creditNote.lines.map((line) => ({
					description: line.description,
					amount: line.amount,
				}))
			: [
					{
						description: `Credit against invoice ${invoiceNumber}`,
						amount: creditNote.amount,
					},
				];
	for (const line of lines) {
		const rows = wrap(line.description, DESCRIPTION_WIDTH, BODY, "regular");
		ensure(rows.length * ROW, true);
		right(money(line.amount, currency), RIGHT);
		for (const row of rows) {
			text(row, LEFT);
			y -= ROW;
		}
	}
	y += ROW - 6;
	rule();
	y -= ROW + 2;

	const totals: [string, string, PdfFont][] = [
		["Credit total", money(creditNote.amount, currency), "bold"],
	];
	if (creditNote.tax > 0) {
		totals.push(["VAT included", money(creditNote.tax, currency), "regular"]);
	}
	for (const [label, value, font] of totals) {
		ensure(ROW);
		text(label, TOTALS_LEFT, BODY, font);
		right(value, RIGHT, BODY, font);
		y -= ROW + 2;
	}

	y -= 12;
	ensure(2 * ROW);
	text("Applied as", LEFT, SMALL, "bold");
	y -= ROW;
	text(CREDIT_NOTE_OUTCOME_LABEL[creditNote.outcome], LEFT);
	y -= ROW;

	if (creditNote.memo) {
		y -= 12;
		const rows = wrap(creditNote.memo, RIGHT - LEFT, BODY, "regular");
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

export const renderCreditNoteDocument = (
	input: CreditNoteDocumentInput,
): Uint8Array<ArrayBuffer> => buildPdf(layoutCreditNoteDocument(input));
