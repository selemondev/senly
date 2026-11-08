import { PaymentProviders } from "@senly/shared";

import type { UnverifiedC2BReason } from "@/core/api/routes/providers/daraja-c2b";
import type {
	InternalAdapter,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";

import type {
	C2BCallbackBody,
	DarajaClient,
	ParsedC2BCallback,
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

type C2BConfirmationBinding = Pick<
	ParsedC2BCallback,
	"bill_ref_number" | "transaction_amount" | "msisdn"
>;

const c2bConfirmationBindingKey = (transactionId: string) =>
	`daraja:c2b_confirmation_binding:${transactionId}`;

const c2bConflictKey = (transactionId: string) =>
	`daraja:c2b_conflicting:${transactionId}`;

export const recordC2BConfirmationBinding = async (
	redis: Pick<RedisClient, "get" | "set" | "setIfAbsent">,
	callback: ParsedC2BCallback,
): Promise<"first" | "repeat" | "conflict"> => {
	const key = c2bConfirmationBindingKey(callback.transaction_id);
	const binding: C2BConfirmationBinding = {
		bill_ref_number: callback.bill_ref_number,
		transaction_amount: callback.transaction_amount,
		msisdn: callback.msisdn,
	};
	if (
		redis.setIfAbsent &&
		(await redis.setIfAbsent(key, binding, ISSUED_QUERY_TTL_MS))
	) {
		return "first";
	}
	const stored = await redis.get<C2BConfirmationBinding>(key);
	if (!stored) {
		await redis.set(key, binding, ISSUED_QUERY_TTL_MS);
		return "first";
	}
	if (
		stored.bill_ref_number === binding.bill_ref_number &&
		stored.transaction_amount === binding.transaction_amount &&
		stored.msisdn === binding.msisdn
	) {
		return "repeat";
	}
	await redis.set<boolean>(
		c2bConflictKey(callback.transaction_id),
		true,
		ISSUED_QUERY_TTL_MS,
	);
	return "conflict";
};

const CONFLICTING_CONFIRMATIONS =
	"conflicting_confirmations" satisfies UnverifiedC2BReason;

export const isConflictingC2BReceipt = (
	receipt: Pick<PaymentReceiptRecord, "raw_payload"> | null,
) => {
	const verification = receipt?.raw_payload.verification;
	return (
		typeof verification === "object" &&
		verification !== null &&
		"reason" in verification &&
		verification.reason === CONFLICTING_CONFIRMATIONS
	);
};

export const isC2BConfirmationConflicting = async (
	redis: Pick<RedisClient, "get">,
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentReceiptByProviderTransactionId"
	>,
	transactionId: string,
) =>
	(await redis.get<boolean>(c2bConflictKey(transactionId))) === true ||
	isConflictingC2BReceipt(
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			PaymentProviders.DARAJA,
			transactionId,
		),
	);
