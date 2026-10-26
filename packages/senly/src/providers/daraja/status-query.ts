import type { RedisClient } from "@/core/types/redis";

import type {
	DarajaClient,
	TransactionStatusQueryRequest,
	TransactionStatusQueryResponse,
} from "./types";

const ISSUED_QUERY_TTL_MS = 24 * 60 * 60_000;

export type IssuedTransactionStatusQuery = {
	original_conversation_id: string | null;
};

export const issuedTransactionStatusQueryKey = (
	originatorConversationId: string,
) => `daraja:txn_status_query:${originatorConversationId}`;

/** Sends a Transaction Status query and records its OriginatorConversationID; Results for unrecorded ids are refused. */
export const issueTransactionStatusQuery = async (
	client: Pick<DarajaClient, "transactionStatusQuery">,
	redis: Pick<RedisClient, "set">,
	request: TransactionStatusQueryRequest,
): Promise<TransactionStatusQueryResponse> => {
	const ack = await client.transactionStatusQuery(request);
	if (!ack.OriginatorConversationID) {
		throw new Error(
			"Daraja transaction status acknowledgement has no OriginatorConversationID.",
		);
	}
	await redis.set<IssuedTransactionStatusQuery>(
		issuedTransactionStatusQueryKey(ack.OriginatorConversationID),
		{ original_conversation_id: request.original_conversation_id ?? null },
		ISSUED_QUERY_TTL_MS,
	);
	return ack;
};

export const findIssuedTransactionStatusQuery = (
	redis: Pick<RedisClient, "get">,
	originatorConversationId: string,
) =>
	redis.get<IssuedTransactionStatusQuery>(
		issuedTransactionStatusQueryKey(originatorConversationId),
	);
