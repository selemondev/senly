import * as z from "zod";

import type {
	ParsedC2BCallback,
	ParsedTransactionStatusResult,
} from "@/core/providers/daraja/types";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	PaymentCallbackJobData,
	RefundResultJobData,
} from "@/core/types/queues.interface";

const providerMetadataSchema = z.record(z.string(), z.unknown()).catch({});

export const providerMetadataRecord = (
	intent: Pick<PaymentIntentResponse, "provider_metadata">,
) => providerMetadataSchema.parse(intent.provider_metadata ?? {});

export const providerCallbackIdField = (
	providerCallbackId: string | undefined,
) => (providerCallbackId ? { provider_callback_id: providerCallbackId } : {});

export const stkResultMetadata = (
	data: Pick<
		PaymentCallbackJobData,
		| "provider_transaction_id"
		| "result_code"
		| "result_description"
		| "provider_callback_id"
	>,
	merchantRequestId: string | undefined,
) => ({
	merchant_request_id: merchantRequestId,
	checkout_request_id: data.provider_transaction_id,
	result_code: data.result_code,
	result_desc: data.result_description,
	...providerCallbackIdField(data.provider_callback_id),
});

export const c2bPaymentMetadata = (
	callback: Pick<ParsedC2BCallback, "transaction_id">,
) => ({
	provider_receipt_number: callback.transaction_id,
});

export const transactionStatusResultFields = (
	result: Pick<
		ParsedTransactionStatusResult,
		"transaction_status" | "result_code" | "result_desc"
	>,
	providerCallbackId: string | undefined,
) => ({
	transaction_status_result: undefined,
	transaction_status: result.transaction_status,
	transaction_status_result_code: result.result_code,
	transaction_status_result_desc: result.result_desc,
	...providerCallbackIdField(providerCallbackId),
});

export const reversalResultFields = (
	data: Pick<
		RefundResultJobData,
		| "result_code"
		| "result_description"
		| "provider_transaction_id"
		| "reversed_amount"
		| "provider_callback_id"
	>,
) => ({
	reversal_result: undefined,
	reversal_result_code: data.result_code,
	reversal_result_desc: data.result_description,
	reversal_transaction_id: data.provider_transaction_id ?? null,
	reversal_result_amount: data.reversed_amount,
	...providerCallbackIdField(data.provider_callback_id),
});

const reversalAckSchema = z
	.object({
		ResponseCode: z.string().optional().catch(undefined),
		ResponseDescription: z.string().optional().catch(undefined),
	})
	.catch({});

// STRUCTURAL: a provider's reversal acknowledgement is untyped until read here.
export const reversalAckFields = (raw: unknown) => {
	const ack = reversalAckSchema.parse(raw);
	return {
		response_code: ack.ResponseCode,
		response_description: ack.ResponseDescription,
	};
};
