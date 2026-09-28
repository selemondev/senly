import { paymentIntentStatusSchema } from "../../../../src/lanes/domain/contract";
import type { PaymentIntentStatus } from "../../../../src/lanes/domain/contract";

export const PAYMENT_INTENT_STATUS_LABELS: Record<PaymentIntentStatus, string> =
	{
		REQUIRES_CONFIRMATION: "Requires confirmation",
		PROCESSING: "Processing",
		REQUIRES_ACTION: "Requires action",
		SUCCEEDED: "Succeeded",
		FAILED: "Failed",
		CANCELED: "Canceled",
	};

/**
 * For wire shapes that type the status as a plain string (customer detail).
 * A status this Studio does not know yet shows as sent rather than vanishing.
 */
export const paymentIntentStatusLabel = (status: string): string => {
	const known = paymentIntentStatusSchema.safeParse(status);
	return known.success ? PAYMENT_INTENT_STATUS_LABELS[known.data] : status;
};
