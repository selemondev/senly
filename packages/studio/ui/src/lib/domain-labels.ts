import { deliveryStatusSchema } from "../../../src/lanes/domain/contract";
import type {
	CustomerBalanceTransactionType,
	DeliveryStatus,
	DeliveryTrigger,
	TransactionStatus,
	TransactionType,
} from "../../../src/lanes/domain/contract";

export const sentenceCase = (value: string): string => {
	const words = value.trim().toLowerCase().replace(/_+/g, " ");
	return words === ""
		? value
		: `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

export const TRANSACTION_STATUS_LABELS: Record<TransactionStatus, string> = {
	PENDING: "Pending",
	COMPLETED: "Completed",
	FAILED: "Failed",
	REVERSED: "Reversed",
};

export const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
	PAYMENT: "Payment",
};

export const providerLabel = (provider: string): string =>
	sentenceCase(provider);

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
	PENDING: "Pending",
	PROCESSING: "Sending",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	RETRYING: "Retrying",
};

export const deliveryStatusLabel = (status: string): string => {
	const known = deliveryStatusSchema.safeParse(status);
	return known.success
		? DELIVERY_STATUS_LABELS[known.data]
		: sentenceCase(status);
};

export const DELIVERY_TRIGGER_LABELS: Record<DeliveryTrigger, string> = {
	SYSTEM: "Automatic",
	MANUAL: "Manual",
	RETRY: "Retry",
};

export const STATUS_FILTER_LABEL = "Filter by status";
export const ALL_STATUSES_LABEL = "All statuses";

export const LEDGER_ACCOUNT_LABELS = {
	PROVIDER_CLEARING: "Provider clearing",
	PROVIDER_PAYOUT_FLOAT: "Provider payout float",
	PROVIDER_FEES: "Provider fees",
	PAYOUTS_PAYABLE: "Payouts payable",
	CUSTOMER_RECEIVABLE: "Customer receivable",
	REVENUE: "Revenue",
	DEFERRED_REVENUE: "Deferred revenue",
	REFUNDS_PAYABLE: "Refunds payable",
	CREDITS_LIABILITY: "Credits liability",
	VAT_PAYABLE: "VAT payable",
	CUSTOMER_BALANCE: "Customer balance",
	ROUNDING_DIFFERENCES: "Rounding differences",
} satisfies Record<string, string>;
const LEDGER_ACCOUNT_LABEL_MAP = new Map<string, string>(
	Object.entries(LEDGER_ACCOUNT_LABELS),
);
export const ledgerAccountLabel = (account: string): string =>
	LEDGER_ACCOUNT_LABEL_MAP.get(account.toUpperCase()) ?? sentenceCase(account);

export const LEDGER_SOURCE_LABELS = {
	payment_intent: "Payment intent",
	refund: "Refund",
	customer_balance_transaction: "Balance transaction",
	invoice: "Invoice",
	revenue_recognition: "Revenue recognition",
	credit_note: "Credit note",
} satisfies Record<string, string>;
const LEDGER_SOURCE_LABEL_MAP = new Map<string, string>(
	Object.entries(LEDGER_SOURCE_LABELS),
);
export const ledgerSourceLabel = (source: string): string =>
	LEDGER_SOURCE_LABEL_MAP.get(source.toLowerCase()) ?? sentenceCase(source);

export const REFUND_REASON_LABELS = {
	REQUESTED_BY_CUSTOMER: "Requested by customer",
	DUPLICATE: "Duplicate",
	FRAUDULENT: "Fraudulent",
	OTHER: "Other",
	EXTERNAL_REVERSAL: "External reversal",
} satisfies Record<string, string>;
const REFUND_REASON_LABEL_MAP = new Map<string, string>(
	Object.entries(REFUND_REASON_LABELS),
);
export const refundReasonLabel = (reason: string | null): string =>
	reason === null
		? "—"
		: (REFUND_REASON_LABEL_MAP.get(reason.toUpperCase()) ??
			sentenceCase(reason));

export const REFUND_REVIEW_LABELS = {
	late_success_exceeds_refundable:
		"The provider confirmed this refund after other refunds used the payment",
} satisfies Record<string, string>;
const REFUND_REVIEW_LABEL_MAP = new Map<string, string>(
	Object.entries(REFUND_REVIEW_LABELS),
);
export const refundReviewLabel = (reason: string): string =>
	REFUND_REVIEW_LABEL_MAP.get(reason) ?? sentenceCase(reason);

export const receiptReviewReasonLabel = (reason: string | null): string =>
	reason === null ? "—" : sentenceCase(reason);

export const BALANCE_TRANSACTION_TYPE_LABELS: Record<
	CustomerBalanceTransactionType,
	string
> = {
	PRORATION_CREDIT: "Proration credit",
	PAYMENT_RECEIPT: "Payment receipt",
	INVOICE_APPLIED: "Applied to invoice",
	INVOICE_VOID_RETURNED: "Returned from void",
	REFUND: "Refund",
	REFUND_RETURNED: "Refund returned",
	REFUND_RECLAIMED: "Refund reclaimed",
	PAYOUT: "Payout",
	PAYOUT_RETURNED: "Payout returned",
	PAYOUT_RECLAIMED: "Payout reclaimed",
	ADJUSTMENT: "Adjustment",
	CREDIT_NOTE: "Credit note",
	CREDIT_NOTE_VOID: "Credit note voided",
};
