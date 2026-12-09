import { createHmac } from "node:crypto";

import { ApiError, ProviderUnavailableError } from "@senly/errors";
import type { LogFieldInput } from "@senly/logger";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import { DARAJA_CATALOG_NETWORK } from "@/core/providers/catalog";
import { deriveInstanceKey } from "@/core/security/instance-key";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type {
	InternalAdapter,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";

import { DARAJA_TOKEN_FETCH_FAILURE_CODE } from "./initiation-outcome";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import type {
	C2BCallbackBody,
	DarajaClient,
	ParsedC2BCallback,
	TransactionStatusQueryRequest,
	TransactionStatusQueryResponse,
} from "./types";

const ISSUED_QUERY_TTL_MS = 24 * 60 * 60_000;

export type ProtectedC2BConfirmation = C2BCallbackBody & {
	msisdn_sealed?: string;
};

export const protectC2BConfirmation = (
	confirmation: C2BCallbackBody,
	instanceSecret: string,
): ProtectedC2BConfirmation => ({
	...confirmation,
	MSISDN: "",
	FirstName: "",
	MiddleName: "",
	LastName: "",
	msisdn_sealed: sealSecret(confirmation.MSISDN, instanceSecret),
});

export const restoreC2BConfirmation = (
	stored: ProtectedC2BConfirmation,
	instanceSecret: string,
	logger?: {
		warn: (message: string, fields?: LogFieldInput) => void;
	},
): C2BCallbackBody => {
	const { msisdn_sealed: sealedMsisdn, ...confirmation } = stored;
	if (!sealedMsisdn) return confirmation;
	try {
		return {
			...confirmation,
			MSISDN: openSecret(sealedMsisdn, instanceSecret),
		};
	} catch (error) {
		logger?.warn(
			"C2B verification: the payer MSISDN no longer opens with the instance secret; the confirmation is judged without it",
			{
				code: "DARAJA_C2B_MSISDN_UNREADABLE",
				transactionId: confirmation.TransID,
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			},
		);
		return { ...confirmation, MSISDN: "" };
	}
};

export type IssuedTransactionStatusQuery = {
	original_conversation_id: string | null;
	c2b_confirmation?: ProtectedC2BConfirmation;
	c2b_receipt?: string;
	stk_receipt?: { callback: PaymentCallbackJobData };
};

export const issuedTransactionStatusQueryKey = (
	originatorConversationId: string,
) => `provider:daraja:txn_status_query:${originatorConversationId}`;

export const issueTransactionStatusQuery = async (
	client: Pick<DarajaClient, "transactionStatusQuery">,
	redis: Pick<RedisClient, "set">,
	request: TransactionStatusQueryRequest,
	options: {
		signal: AbortSignal;
		c2bConfirmation?: ProtectedC2BConfirmation;
		c2bReceipt?: string;
		stkReceipt?: { callback: PaymentCallbackJobData };
	},
): Promise<TransactionStatusQueryResponse> => {
	const ack = await client.transactionStatusQuery(request, {
		signal: options.signal,
	});
	if (!ack.OriginatorConversationID) {
		throw new Error(
			"Daraja transaction status acknowledgement has no OriginatorConversationID.",
		);
	}
	const issuedQuery: IssuedTransactionStatusQuery = {
		original_conversation_id: request.original_conversation_id ?? null,
		c2b_receipt: options.c2bReceipt,
	};
	if (options?.c2bConfirmation) {
		issuedQuery.c2b_confirmation = options.c2bConfirmation;
	}
	if (options?.stkReceipt) {
		issuedQuery.stk_receipt = options.stkReceipt;
	}
	await redis.set<IssuedTransactionStatusQuery>(
		issuedTransactionStatusQueryKey(ack.OriginatorConversationID),
		issuedQuery,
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

const stkReceiptContradictionKey = (paymentIntentId: string, receipt: string) =>
	`provider:daraja:stk_receipt_contradicted:${stripPrefix(paymentIntentId)}:${receipt}`;

export const recordStkReceiptContradiction = (
	redis: Pick<RedisClient, "set">,
	paymentIntentId: string,
	receipt: string,
) =>
	redis.set<boolean>(
		stkReceiptContradictionKey(paymentIntentId, receipt),
		true,
		ISSUED_QUERY_TTL_MS,
	);

export const isStkReceiptContradicted = async (
	redis: Pick<RedisClient, "get">,
	paymentIntentId: string,
	receipt: string,
) =>
	(await redis.get<boolean>(
		stkReceiptContradictionKey(paymentIntentId, receipt),
	)) === true;

const c2bContradictionKey = (transactionId: string) =>
	`provider:daraja:c2b_contradicted:${transactionId}`;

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

export const isTransactionStatusQueryUnavailable = (error: Error): boolean =>
	error instanceof TypeError ||
	error.name === "TimeoutError" ||
	error.name === "AbortError" ||
	error instanceof ProviderUnavailableError ||
	(error instanceof ApiError &&
		(error.errorCode === DARAJA_TOKEN_FETCH_FAILURE_CODE ||
			error.statusCode === 429 ||
			error.statusCode >= 500));

export type UnverifiedC2BReason =
	| "verification_unavailable"
	| "provider_inactive"
	| "no_transaction_status_result"
	| "contradicted_by_transaction_status"
	| "conflicting_confirmations";

export type C2BConfirmationBinding = Pick<
	ParsedC2BCallback,
	"bill_ref_number" | "transaction_amount" | "msisdn"
>;

const CONFLICTING_CONFIRMATIONS: UnverifiedC2BReason =
	"conflicting_confirmations";

export type C2BConflictEvidence = C2BConfirmationBinding & {
	msisdn_masked?: string;
};

export const c2bVerificationMarker = (
	reason: UnverifiedC2BReason,
	confirmations: C2BConflictEvidence[] = [],
) =>
	reason === CONFLICTING_CONFIRMATIONS
		? {
				status: "conflicting",
				code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
				reason,
				confirmations: confirmations.map((confirmation) => ({
					bill_ref_number: confirmation.bill_ref_number,
					transaction_amount: confirmation.transaction_amount,
					msisdn:
						confirmation.msisdn_masked ?? maskPhoneNumber(confirmation.msisdn),
				})),
			}
		: {
				status: "unverified",
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				reason,
			};

const c2bConfirmationBindingSchema = z.object({
	bill_ref_number: z.string(),
	transaction_amount: z.number(),
	msisdn: z.string(),
});

export const sameC2BConfirmationBinding = (
	a: StoredC2BBinding,
	b: StoredC2BBinding,
) =>
	a.bill_ref_number === b.bill_ref_number &&
	a.transaction_amount === b.transaction_amount &&
	a.msisdn_hash === b.msisdn_hash;

const storedC2BBindingSchema = z.union([
	z.object({
		bill_ref_number: z.string(),
		transaction_amount: z.number(),
		msisdn_hash: z.string(),
		msisdn_masked: z.string(),
	}),
	c2bConfirmationBindingSchema,
]);

export type StoredC2BBinding = {
	bill_ref_number: string;
	transaction_amount: number;
	msisdn_hash: string;
	msisdn_masked: string;
};

export const storedC2BBinding = (
	binding: C2BConfirmationBinding,
	instanceSecret: string,
): StoredC2BBinding => ({
	bill_ref_number: binding.bill_ref_number,
	transaction_amount: binding.transaction_amount,
	msisdn_hash: createHmac(
		"sha256",
		deriveInstanceKey(instanceSecret, "c2b-binding"),
	)
		.update(binding.msisdn)
		.digest("hex"),
	msisdn_masked: maskPhoneNumber(binding.msisdn),
});

// STRUCTURAL: Redis holds bindings written by this release (hashed) and by earlier ones (clear MSISDN).
const readStoredC2BBinding = (
	value: unknown,
	instanceSecret: string,
): StoredC2BBinding | null => {
	const parsed = storedC2BBindingSchema.safeParse(value);
	if (!parsed.success) return null;
	return "msisdn_hash" in parsed.data
		? parsed.data
		: storedC2BBinding(parsed.data, instanceSecret);
};

export const c2bConflictEvidence = (
	stored: StoredC2BBinding,
): C2BConflictEvidence => ({
	bill_ref_number: stored.bill_ref_number,
	transaction_amount: stored.transaction_amount,
	msisdn: "",
	msisdn_masked: stored.msisdn_masked,
});

export const c2bReceiptCallback = (
	callback: ParsedC2BCallback,
	instanceSecret: string,
) => ({
	transaction_type: callback.transaction_type,
	transaction_id: callback.transaction_id,
	transaction_time: callback.transaction_time,
	transaction_at: callback.transaction_at,
	business_short_code: callback.business_short_code,
	invoice_number: callback.invoice_number,
	org_account_balance: callback.org_account_balance,
	third_party_transaction_id: callback.third_party_transaction_id,
	msisdn_is_masked: callback.msisdn_is_masked,
	...storedC2BBinding(callback, instanceSecret),
});

const c2bValidationBindingKey = (transactionId: string) =>
	`daraja:c2b_validation_binding:${transactionId}`;

const c2bConfirmationBindingKey = (transactionId: string) =>
	`daraja:c2b_confirmation_binding:${transactionId}`;

const c2bConflictKey = (transactionId: string) =>
	`provider:daraja:c2b_conflicting:${transactionId}`;

export const recordC2BValidationBinding = async (
	redis: Pick<RedisClient, "setIfAbsent">,
	instanceSecret: string,
	callback: ParsedC2BCallback,
) => {
	const binding = storedC2BBinding(callback, instanceSecret);
	await redis.setIfAbsent?.(
		c2bValidationBindingKey(callback.transaction_id),
		{ ...binding, msisdn: binding.msisdn_masked },
		ISSUED_QUERY_TTL_MS,
	);
};

export type C2BConfirmationBindingOutcome =
	| { kind: "first" | "repeat" | "unavailable" }
	| { kind: "conflict"; first: C2BConflictEvidence };

export const recordC2BConfirmationBinding = async (
	redis: Pick<RedisClient, "get" | "set" | "setIfAbsent">,
	instanceSecret: string,
	callback: ParsedC2BCallback,
): Promise<C2BConfirmationBindingOutcome> => {
	if (!redis.setIfAbsent) return { kind: "unavailable" };
	const binding = storedC2BBinding(callback, instanceSecret);
	const recordConflict = async (first: StoredC2BBinding) => {
		await redis.set<boolean>(
			c2bConflictKey(callback.transaction_id),
			true,
			ISSUED_QUERY_TTL_MS,
		);
		return { kind: "conflict" as const, first: c2bConflictEvidence(first) };
	};

	const validated = readStoredC2BBinding(
		await redis.get(c2bValidationBindingKey(callback.transaction_id)),
		instanceSecret,
	);
	if (
		validated &&
		(validated.bill_ref_number !== binding.bill_ref_number ||
			validated.transaction_amount !== binding.transaction_amount)
	) {
		return recordConflict(validated);
	}

	const key = c2bConfirmationBindingKey(callback.transaction_id);
	for (let attempt = 0; attempt < 2; attempt++) {
		if (await redis.setIfAbsent(key, binding, ISSUED_QUERY_TTL_MS)) {
			return { kind: "first" };
		}
		const stored = readStoredC2BBinding(await redis.get(key), instanceSecret);
		if (stored) {
			return stored.bill_ref_number === binding.bill_ref_number &&
				stored.transaction_amount === binding.transaction_amount &&
				stored.msisdn_hash === binding.msisdn_hash
				? { kind: "repeat" }
				: recordConflict(stored);
		}
	}
	return { kind: "unavailable" };
};

const conflictingVerificationSchema = z.object({
	reason: z.literal(CONFLICTING_CONFIRMATIONS),
});

export const isConflictingC2BReceipt = (
	receipt: Pick<PaymentReceiptRecord, "raw"> | null,
) => conflictingVerificationSchema.safeParse(receipt?.raw.verification).success;

export const receiptC2BConfirmationBinding = (
	receipt: Pick<PaymentReceiptRecord, "raw">,
	instanceSecret: string,
) => readStoredC2BBinding(receipt.raw.callback, instanceSecret);

const c2bConflictEvidenceSchema = z.object({
	confirmations: z.array(z.unknown()).min(1),
});

export const shouldWriteC2BConflictMarker = (
	receipt: Pick<PaymentReceiptRecord, "raw">,
	confirmations: C2BConflictEvidence[],
) =>
	!isConflictingC2BReceipt(receipt) ||
	(confirmations.length > 0 &&
		!c2bConflictEvidenceSchema.safeParse(receipt.raw.verification).success);

export const markC2BReceiptConflicting = async (
	internalAdapter: Pick<InternalAdapter, "updatePaymentReceiptUnderLock">,
	receiptId: string,
	confirmations: C2BConflictEvidence[],
): Promise<PaymentReceiptRecord | null> => {
	let locked: PaymentReceiptRecord | null = null;
	await internalAdapter.updatePaymentReceiptUnderLock(receiptId, (current) => {
		locked = current;
		return shouldWriteC2BConflictMarker(current, confirmations)
			? {
					raw: {
						...current.raw,
						verification: c2bVerificationMarker(
							CONFLICTING_CONFIRMATIONS,
							confirmations,
						),
					},
				}
			: null;
	});
	return locked;
};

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
			DARAJA_PROVIDER_ID,
			DARAJA_CATALOG_NETWORK.id,
			transactionId,
		),
	);
