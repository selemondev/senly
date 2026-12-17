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

export const paymentIntentStatusLabel = (status: string): string => {
	const known = paymentIntentStatusSchema.safeParse(status);
	return known.success ? PAYMENT_INTENT_STATUS_LABELS[known.data] : status;
};

const visibleText = z.string().regex(/\S/).nullable().catch(null);

const providerMetadataSchema = z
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
		requestId: metadata.checkout_request_id ?? metadata.CheckoutRequestID,
		merchantRequestId:
			metadata.merchant_request_id ?? metadata.MerchantRequestID,
		result: metadata.ResultDesc ?? metadata.result_desc,
	}));

export type ProviderReferenceFields = z.infer<typeof providerMetadataSchema>;

const NO_PROVIDER_FIELDS: ProviderReferenceFields = {
	receipt: null,
	requestId: null,
	merchantRequestId: null,
	result: null,
};

export const providerReferenceFields = (
	providerMetadata: unknown,
): ProviderReferenceFields => {
	const parsed = providerMetadataSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data : NO_PROVIDER_FIELDS;
};

const transactionReceiptSchema = z.object({ receiptNumber: visibleText });

export const transactionReceipt = (
	providerMetadata: unknown,
): string | null => {
	const parsed = transactionReceiptSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data.receiptNumber : null;
};
