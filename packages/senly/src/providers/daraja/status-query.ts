import type { RedisClient } from "@/core/types/redis";

import type {
	C2BCallbackBody,
	DarajaClient,
	TransactionStatusQueryRequest,
	TransactionStatusQueryResponse,
} from "./types";

const ISSUED_QUERY_TTL_MS = 24 * 60 * 60_000;

export type IssuedTransactionStatusQuery = {
	original_conversation_id: string | null;
	c2b_confirmation?: C2BCallbackBody;
};

export const issuedTransactionStatusQueryKey = (
	originatorConversationId: string,
) => `daraja:txn_status_query:${originatorConversationId}`;

export const issueTransactionStatusQuery = async (
	client: Pick<DarajaClient, "transactionStatusQuery">,
	redis: Pick<RedisClient, "set">,
	request: TransactionStatusQueryRequest,
	options?: { c2bConfirmation?: C2BCallbackBody },
): Promise<TransactionStatusQueryResponse> => {
	const ack = await client.transactionStatusQuery(request);
	if (!ack.OriginatorConversationID) {
		throw new Error(
			"Daraja transaction status acknowledgement has no OriginatorConversationID.",
		);
	}
	await redis.set<IssuedTransactionStatusQuery>(
		issuedTransactionStatusQueryKey(ack.OriginatorConversationID),
		{
			original_conversation_id: request.original_conversation_id ?? null,
			...(options?.c2bConfirmation
				? { c2b_confirmation: options.c2bConfirmation }
				: {}),
		},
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

const c2bContradictionKey = (transactionId: string) =>
	`daraja:c2b_contradicted:${transactionId}`;

export const recordC2BContradiction = (
	redis: Pick<RedisClient, "set">,
	transactionId: string,
) =>
	redis.set<boolean>(
		c2bContradictionKey(transactionId),
		true,
		ISSUED_QUERY_TTL_MS,
	);

export const isC2BContradicted = async (
	redis: Pick<RedisClient, "get">,
	transactionId: string,
) => (await redis.get<boolean>(c2bContradictionKey(transactionId))) === true;
