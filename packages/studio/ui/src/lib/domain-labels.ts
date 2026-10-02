import { deliveryStatusSchema } from "../../../src/lanes/domain/contract";
import type {
	DeliveryStatus,
	DeliveryTrigger,
	TransactionStatus,
	TransactionType,
} from "../../../src/lanes/domain/contract";

/** `PAST_DUE` → `Past due`: an enum label a status map does not know yet. */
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
	REFUND: "Refund",
};

export const PROVIDER_LABELS: Record<string, string> = {
	DARAJA: "M-Pesa (Daraja)",
};

export const providerLabel = (provider: string): string =>
	PROVIDER_LABELS[provider.toUpperCase()] ?? sentenceCase(provider);

/** PROCESSING is the worker sending it, which is what the reader sees happen. */
export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
	PENDING: "Pending",
	PROCESSING: "Sending",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	RETRYING: "Retrying",
};

/** For wire shapes that carry the status as a plain string (an event row). */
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

/** Every list's status filter, worded once. */
export const STATUS_FILTER_LABEL = "Filter by status";
export const ALL_STATUSES_LABEL = "All statuses";

/** `ledger_account` (`packages/senly/src/generated/drizzle/pg/enums.ts:178-185`). */
export const LEDGER_ACCOUNT_LABELS: Record<string, string> = {
	MPESA_CLEARING: "M-Pesa clearing",
	CUSTOMER_RECEIVABLE: "Customer receivable",
	REVENUE: "Revenue",
	REFUNDS_PAYABLE: "Refunds payable",
	CREDITS_LIABILITY: "Credits liability",
	VAT_PAYABLE: "VAT payable",
};
export const ledgerAccountLabel = (account: string): string =>
	LEDGER_ACCOUNT_LABELS[account.toUpperCase()] ?? sentenceCase(account);

/** What wrote a ledger leg, as `ledger_entries.source_type` stores it. */
export const LEDGER_SOURCE_LABELS: Record<string, string> = {
	payment_intent: "Payment intent",
	refund: "Refund",
};
export const ledgerSourceLabel = (source: string): string =>
	LEDGER_SOURCE_LABELS[source.toLowerCase()] ?? sentenceCase(source);

/** `refund_reason` (`enums.ts:163-168`). */
export const REFUND_REASON_LABELS: Record<string, string> = {
	REQUESTED_BY_CUSTOMER: "Requested by customer",
	DUPLICATE: "Duplicate",
	FRAUDULENT: "Fraudulent",
	OTHER: "Other",
};
export const refundReasonLabel = (reason: string | null): string =>
	reason === null
		? "—"
		: (REFUND_REASON_LABELS[reason.toUpperCase()] ?? sentenceCase(reason));
