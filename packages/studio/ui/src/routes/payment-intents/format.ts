import * as z from "zod";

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

/** Text with at least one visible character; a blank value reads as absent. */
const visibleText = z.string().regex(/\S/).nullable().catch(null);

/**
 * The M-Pesa facts in an intent's `providerMetadata`. A parsed callback
 * carries the worker's snake_case keys; an intent the STK status query
 * recovered keeps only Daraja's own `MerchantRequestID`, `CheckoutRequestID`
 * and `ResultDesc`, so each falls back to that casing. Each field heals to
 * null on its own, so one odd value never hides the rest.
 */
const mpesaMetadataSchema = z
	.object({
		provider_receipt_number: visibleText,
		checkout_request_id: visibleText,
		CheckoutRequestID: visibleText,
		merchant_request_id: visibleText,
		MerchantRequestID: visibleText,
		ResultDesc: visibleText,
		result_desc: visibleText,
	})
	.transform((metadata) => ({
		receipt: metadata.provider_receipt_number,
		checkoutRequestId:
			metadata.checkout_request_id ?? metadata.CheckoutRequestID,
		merchantRequestId:
			metadata.merchant_request_id ?? metadata.MerchantRequestID,
		result: metadata.ResultDesc ?? metadata.result_desc,
	}));

export type MpesaFields = z.infer<typeof mpesaMetadataSchema>;

const NO_MPESA_FIELDS: MpesaFields = {
	receipt: null,
	checkoutRequestId: null,
	merchantRequestId: null,
	result: null,
};

export const mpesaFields = (providerMetadata: unknown): MpesaFields => {
	const parsed = mpesaMetadataSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data : NO_MPESA_FIELDS;
};

const transactionReceiptSchema = z.object({ receiptNumber: visibleText });

/** The M-Pesa receipt a transaction's `providerMetadata` carries, healed like the intent's fields. */
export const transactionReceipt = (
	providerMetadata: unknown,
): string | null => {
	const parsed = transactionReceiptSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data.receiptNumber : null;
};
