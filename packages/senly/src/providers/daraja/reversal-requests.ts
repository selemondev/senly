import * as z from "zod";

import { readSendState } from "@/core/payments/send-state";
import type { RefundResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";

const RETIRED_REVERSAL_REQUEST_TTL_MS = 90 * 24 * 60 * 60_000;

const retiredReversalRequestKey = (originatorConversationId: string) =>
	`provider:daraja:retired_reversal_request:${originatorConversationId}`;

const reversalRequestSchema = z.object({
	originator_conversation_id: z.string().min(1),
	conversation_id: z.string().min(1).optional().catch(undefined),
	reversal_amount: z.number().int().optional().catch(undefined),
});

export type ReversalRequest = z.infer<typeof reversalRequestSchema>;

export const REVERSAL_REQUESTED_AT = "reversal_requested_at_ms";

const requestStateSchema = z.object({
	originator_conversation_id: z.string().min(1).optional(),
	[REVERSAL_REQUESTED_AT]: z.number().optional(),
	awaiting_receipt: z.boolean().optional(),
	processing_attempt: z.number().int().positive().optional(),
	reversal_attempts: z.number().int().optional(),
	conversation_id: z.string().min(1).optional().catch(undefined),
	reversal_amount: z.number().int().optional().catch(undefined),
	retired_reversal_requests: z
		.array(reversalRequestSchema)
		.catch([])
		.default([]),
});

export const reversalSendStateFields = (refund: {
	provider_metadata: unknown;
}) => readSendState("refund", requestStateSchema, refund.provider_metadata);

const requestState = reversalSendStateFields;

export const currentReversalRequest = (refund: {
	provider_metadata: unknown;
}): ReversalRequest | null => {
	const state = requestState(refund);
	return state.originator_conversation_id
		? {
				originator_conversation_id: state.originator_conversation_id,
				conversation_id: state.conversation_id,
				reversal_amount: state.reversal_amount,
			}
		: null;
};

export const retiredReversalRequests = (refund: {
	provider_metadata: unknown;
}): ReversalRequest[] => requestState(refund).retired_reversal_requests;

export const recordRetiredReversalRequest = (
	redis: Pick<RedisClient, "set">,
	refundId: string,
	request: ReversalRequest,
) =>
	redis.set<string>(
		retiredReversalRequestKey(request.originator_conversation_id),
		refundId,
		RETIRED_REVERSAL_REQUEST_TTL_MS,
	);

export const findReversalRequest = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findRefundByProviderReference" | "findRefundById"
	>,
	redis: Pick<RedisClient, "get">,
	originatorConversationId: string,
): Promise<{
	refund: RefundResponse;
	request: ReversalRequest | null;
	retired: boolean;
} | null> => {
	const refund = await internalAdapter.findRefundByProviderReference(
		originatorConversationId,
	);
	if (refund) {
		return { refund, request: currentReversalRequest(refund), retired: false };
	}
	const retiredRefundId = await redis.get<string>(
		retiredReversalRequestKey(originatorConversationId),
	);
	const retiredRefund = retiredRefundId
		? await internalAdapter.findRefundById(retiredRefundId)
		: null;
	const request = retiredRefund
		? retiredReversalRequests(retiredRefund).find(
				(entry) =>
					entry.originator_conversation_id === originatorConversationId,
			)
		: undefined;
	return retiredRefund && request
		? { refund: retiredRefund, request, retired: true }
		: null;
};

const unverifiedStkReceiptSchema = z.object({
	unverified_stk_receipt: z.object({
		provider: z.string(),
		provider_account_id: z.string(),
		payment_intent_id: z.string(),
		provider_transaction_id: z.string(),
		provider_event_id: z.string(),
		provider_event_payload_hash: z.string(),
		merchant_request_id: z.string().optional(),
		provider_receipt_number: z.string().min(1),
		amount: z.number().optional(),
		phone_mismatch: z.boolean().optional(),
		transaction_date: z.string().optional(),
		result_code: z.union([z.number(), z.string()]),
		result_description: z.string(),
		verify_with_provider: z.boolean().optional(),
		verification_attempt: z.number().optional(),
		verification_started_at: z.number().optional(),
		receipt_verified: z.boolean().optional(),
		provider_callback_id: z.string().optional(),
	}) satisfies z.ZodType<PaymentCallbackJobData>,
});

export const unverifiedStkReceipt = (
	providerMetadata: unknown,
): PaymentCallbackJobData | null =>
	unverifiedStkReceiptSchema.safeParse(providerMetadata).data
		?.unverified_stk_receipt ?? null;
