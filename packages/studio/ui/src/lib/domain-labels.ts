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
