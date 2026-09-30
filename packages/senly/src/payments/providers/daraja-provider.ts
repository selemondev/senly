import { PaymentProviders, TransactionStatus } from "@senly/shared";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import type {
	DarajaClient,
	STKQueryResponse,
} from "@/core/providers/daraja/types";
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

const DARAJA_STK_FAILURE_CODES = new Set([
	"1", // insufficient balance
	"1019", // transaction expired
	"1032", // request cancelled by user
	"2001", // wrong PIN
	"1037", // user could not be reached / DS timeout
]);

/**
 * Map an M-Pesa STK Query result to a terminal state. Only codes M-Pesa treats as
 * definitive commit; anything ambiguous maps to `null` so the sweeper retries later.
 */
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
 * Daraja (M-Pesa) provider: `initiate` enqueues the payment-initiation job.
 * Pass the instance's configured client so reversal ResultURLs resolve from its
 * `baseURL`; the default client only knows `SENLY_URL`.
 */
export const createDarajaProvider = (
	client: DarajaClient = createDarajaClient(),
): PaymentProvider => {
	const capabilities: readonly ProviderCapability[] = [
		ProviderCapability.INITIATE_PUSH,
		ProviderCapability.COLLECT_C2B,
		ProviderCapability.QUERY_STATUS,
		ProviderCapability.REVERSE,
		ProviderCapability.REGISTER_CALLBACKS,
	];
	const capabilitySet = new Set(capabilities);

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
