import { PaymentProviders } from "@senly/shared";
import * as z from "zod";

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

export type UnverifiedC2BReason =
	| "verification_unavailable"
	| "no_transaction_status_result"
	| "contradicted_by_transaction_status"
	| "conflicting_confirmations";

export const unverifiedC2BMarker = (reason: UnverifiedC2BReason) => ({
	status: "unverified",
	code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
	reason,
});

type C2BConfirmationBinding = Pick<
	ParsedC2BCallback,
	"bill_ref_number" | "transaction_amount" | "msisdn"
>;

const c2bConfirmationBindingSchema = z.object({
	bill_ref_number: z.string(),
	transaction_amount: z.number(),
	msisdn: z.string(),
});

const sameC2BConfirmationBinding = (
	a: C2BConfirmationBinding,
	b: C2BConfirmationBinding,
) =>
	a.bill_ref_number === b.bill_ref_number &&
	a.transaction_amount === b.transaction_amount &&
	a.msisdn === b.msisdn;

const c2bConfirmationBindingKey = (transactionId: string) =>
	`daraja:c2b_confirmation_binding:${transactionId}`;

const c2bConflictKey = (transactionId: string) =>
	`daraja:c2b_conflicting:${transactionId}`;

export const recordC2BConfirmationBinding = async (
	redis: Pick<RedisClient, "get" | "set" | "setIfAbsent">,
	callback: ParsedC2BCallback,
): Promise<{ kind: "first" | "repeat" | "conflict" | "unavailable" }> => {
	if (!redis.setIfAbsent) return { kind: "unavailable" };
	const key = c2bConfirmationBindingKey(callback.transaction_id);
	const binding: C2BConfirmationBinding = {
		bill_ref_number: callback.bill_ref_number,
		transaction_amount: callback.transaction_amount,
		msisdn: callback.msisdn,
	};
	for (let attempt = 0; attempt < 2; attempt++) {
		if (await redis.setIfAbsent(key, binding, ISSUED_QUERY_TTL_MS)) {
			return { kind: "first" };
		}
		const stored = await redis.get<C2BConfirmationBinding>(key);
		if (stored) {
			if (sameC2BConfirmationBinding(stored, binding)) {
				return { kind: "repeat" };
			}
			await redis.set<boolean>(
				c2bConflictKey(callback.transaction_id),
				true,
				ISSUED_QUERY_TTL_MS,
			);
			return { kind: "conflict" };
		}
	}
	return { kind: "unavailable" };
};

const CONFLICTING_CONFIRMATIONS: UnverifiedC2BReason =
	"conflicting_confirmations";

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

export const c2bConfirmationDiffersFromReceipt = (
	receipt: Pick<PaymentReceiptRecord, "raw_payload">,
	callback: C2BConfirmationBinding,
) => {
	const stored = c2bConfirmationBindingSchema.safeParse(
		receipt.raw_payload.callback,
	);
	return stored.success && !sameC2BConfirmationBinding(stored.data, callback);
};

export const markC2BReceiptConflicting = (
	internalAdapter: Pick<InternalAdapter, "updatePaymentReceiptUnderLock">,
	receiptId: string,
) =>
	internalAdapter.updatePaymentReceiptUnderLock(receiptId, (current) =>
		isConflictingC2BReceipt(current)
			? null
			: {
					raw_payload: {
						...current.raw_payload,
						verification: unverifiedC2BMarker(CONFLICTING_CONFIRMATIONS),
					},
				},
	);

export const isC2BConflictRecorded = async (
	redis: Pick<RedisClient, "get">,
	transactionId: string,
) => (await redis.get<boolean>(c2bConflictKey(transactionId))) === true;

export const isC2BConfirmationConflicting = async (
	redis: Pick<RedisClient, "get">,
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentReceiptByProviderTransactionId"
	>,
	transactionId: string,
) =>
	(await isC2BConflictRecorded(redis, transactionId)) ||
	isConflictingC2BReceipt(
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			PaymentProviders.DARAJA,
			transactionId,
		),
	);
