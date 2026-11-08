import * as z from "zod";

import type { RefundResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";

const RETIRED_REVERSAL_REQUEST_TTL_MS = 90 * 24 * 60 * 60_000;

const retiredReversalRequestKey = (originatorConversationId: string) =>
	`daraja:retired_reversal_request:${originatorConversationId}`;

const reversalRequestSchema = z.object({
	originator_conversation_id: z.string().min(1),
	conversation_id: z.string().min(1).optional().catch(undefined),
	reversal_amount: z.number().int().optional().catch(undefined),
});

export type ReversalRequest = z.infer<typeof reversalRequestSchema>;

const requestStateSchema = z.object({
	originator_conversation_id: z.string().min(1).optional().catch(undefined),
	conversation_id: z.string().min(1).optional().catch(undefined),
	reversal_amount: z.number().int().optional().catch(undefined),
	retired_reversal_requests: z
		.array(reversalRequestSchema)
		.catch([])
		.default([]),
});

const requestState = (refund: { provider_metadata: unknown }) =>
	requestStateSchema.safeParse(refund.provider_metadata ?? {}).data ?? {
		retired_reversal_requests: [],
	};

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
