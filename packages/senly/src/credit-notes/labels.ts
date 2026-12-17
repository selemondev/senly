import { CreditNoteOutcome, CreditNoteReason } from "@senly/shared";

export const CREDIT_NOTE_REASON_LABEL: Record<CreditNoteReason, string> = {
	[CreditNoteReason.DUPLICATE]: "Duplicate payment",
	[CreditNoteReason.FRAUDULENT]: "Fraudulent payment",
	[CreditNoteReason.ORDER_CHANGE]: "Order change",
	[CreditNoteReason.PRODUCT_UNSATISFACTORY]: "Product unsatisfactory",
	[CreditNoteReason.OTHER]: "Other",
};

export const CREDIT_NOTE_OUTCOME_LABEL: Record<CreditNoteOutcome, string> = {
	[CreditNoteOutcome.REDUCE_AMOUNT_DUE]: "Lowers the amount due on the invoice",
	[CreditNoteOutcome.REFUND]: "Refunded to the customer over M-PESA",
	[CreditNoteOutcome.CUSTOMER_BALANCE]: "Added to the customer balance",
};
