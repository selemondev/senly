import { PaymentProviders, TransactionStatus } from "@senly/shared";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import type { STKQueryResponse } from "@/core/providers/daraja/types";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";

import type {
	NormalizedReversalAck,
	NormalizedTransactionState,
	PaymentProvider,
} from "../provider-registry";
import { ProviderCapability } from "../provider-registry";

/**
 * Map a Daraja Reversal `Result` code to a terminal refund outcome. Daraja
 * returns ResultCode 0 for an accepted/successful reversal and any nonzero code
 * for a failure (the ResultDesc carries the human-readable reason).
 */
export const mapReversalResultCode = (
	resultCode: number,
): "SUCCEEDED" | "FAILED" => (resultCode === 0 ? "SUCCEEDED" : "FAILED");

/**
 * Map an M-Pesa STK Query result to a normalized terminal state.
 *
 * STK Query is synchronous, which makes it the right primitive for recovering a
 * lost STK callback. We only commit to a terminal state on codes M-Pesa treats
 * as definitive; anything ambiguous (still processing, query itself failed)
 * maps to `null` so the sweeper leaves the intent for a later attempt rather
 * than wrongly marking it failed.
 */
const DARAJA_STK_FAILURE_CODES = new Set([
	"1", // insufficient balance
	"1019", // transaction expired
	"1032", // request cancelled by user
	"2001", // wrong PIN
	"1037", // user could not be reached / DS timeout
]);

export const mapStkQueryResult = (
	response: STKQueryResponse,
): TransactionStatus | null => {
	// ResponseCode reflects whether the *query call* succeeded; if not, the
	// transaction state is indeterminate.
	if (response.ResponseCode !== "0") return null;
	if (response.ResultCode === "0") return TransactionStatus.COMPLETED;
	if (DARAJA_STK_FAILURE_CODES.has(response.ResultCode)) {
		return TransactionStatus.FAILED;
	}
	return null;
};

/**
 * Daraja (M-Pesa) as the first registered provider. This wraps the existing
 * Daraja client/callback pipeline rather than replacing it: `initiate` enqueues
 * exactly the payment-initiation job the engine enqueued before the registry
 * existed, so behavior is unchanged. Reverse/pull capabilities are advertised
 * only once their integrations land.
 */
export const createDarajaProvider = (): PaymentProvider => {
	const capabilities: readonly ProviderCapability[] = [
		ProviderCapability.INITIATE_PUSH,
		ProviderCapability.COLLECT_C2B,
		ProviderCapability.QUERY_STATUS,
		ProviderCapability.REVERSE,
		ProviderCapability.REGISTER_CALLBACKS,
	];
	const capabilitySet = new Set(capabilities);
	const client = createDarajaClient();

	return {
		id: PaymentProviders.DARAJA,
		capabilities: () => capabilities,
		supports: (capability) => capabilitySet.has(capability),
		queryStatus: async ({ providerTransactionId }) => {
			const response = await client.stkQuery({
				checkout_request_id: providerTransactionId,
			});
			const state: NormalizedTransactionState = {
				status: mapStkQueryResult(response),
				providerReference: response.CheckoutRequestID ?? providerTransactionId,
				amount: null,
				raw: response,
			};
			return state;
		},
		reverse: async ({ providerTransactionId, amount, remarks, occasion }) => {
			const response = await client.reversalRequest({
				transaction_id: providerTransactionId,
				amount,
				remarks,
				occasion,
			});
			const ack: NormalizedReversalAck = {
				accepted: response.ResponseCode === "0",
				originatorConversationId: response.OriginatorConversationID ?? null,
				conversationId: response.ConversationID ?? null,
				raw: response,
			};
			return ack;
		},
		initiate: async ({ queues }, intent) => {
			await enqueuePaymentInitiation(queues, {
				payment_intent_id: intent.id,
				provider: PaymentProviders.DARAJA,
				provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
				phone_number: intent.phone_number,
				amount: intent.amount,
				currency: intent.currency,
				description: intent.description ?? undefined,
				account_reference:
					intent.invoice_id ?? intent.subscription_id ?? intent.id,
			});
		},
	};
};
