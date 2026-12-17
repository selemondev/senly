import type {
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
	CreditNoteSummary,
	InvoiceStatus,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";

export const CREDIT_NOTE_STATUS_LABELS: Record<CreditNoteStatus, string> = {
	ISSUED: "Issued",
	VOID: "Void",
};

export const CREDIT_NOTE_STATUS_TONES: Record<CreditNoteStatus, StatusTone> = {
	ISSUED: "positive",
	VOID: "neutral",
};

export const CREDIT_NOTE_OUTCOME_LABELS: Record<CreditNoteOutcome, string> = {
	REDUCE_AMOUNT_DUE: "Reduced amount due",
	REFUND: "Provider refund",
	CUSTOMER_BALANCE: "Customer credit",
};

export const CREDIT_NOTE_REASON_LABELS: Record<CreditNoteReason, string> = {
	DUPLICATE: "Duplicate",
	FRAUDULENT: "Fraudulent",
	ORDER_CHANGE: "Order change",
	PRODUCT_UNSATISFACTORY: "Product unsatisfactory",
	OTHER: "Other",
};

export const creditNoteOutcomesFor = (
	status: InvoiceStatus,
): CreditNoteOutcome[] => {
	switch (status) {
		case "OPEN":
			return ["REDUCE_AMOUNT_DUE"];
		case "PAID":
			return ["REFUND", "CUSTOMER_BALANCE"];
		case "DRAFT":
		case "VOID":
		case "UNCOLLECTIBLE":
			return [];
	}
};

export const canVoidCreditNote = (
	note: Pick<CreditNoteSummary, "status" | "outcome">,
	invoiceStatus: InvoiceStatus | undefined,
): boolean => {
	if (note.status !== "ISSUED") return false;
	if (note.outcome === "CUSTOMER_BALANCE") return true;
	return (
		note.outcome === "REDUCE_AMOUNT_DUE" &&
		(invoiceStatus === undefined || invoiceStatus === "OPEN")
	);
};

export const creditNoteAmount = (
	note: Pick<CreditNoteSummary, "amount" | "currency">,
): string => formatMoney(note.amount, note.currency);
