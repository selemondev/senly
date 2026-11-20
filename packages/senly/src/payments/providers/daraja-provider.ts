import { PaymentProviders, TransactionStatus } from "@senly/shared";

import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "@/core/providers/daraja/stk-result-codes";
import type {
	DarajaClient,
	STKQueryResponse,
} from "@/core/providers/daraja/types";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";

import { initiationAttempt } from "../initiation-attempt";
import type {
	NormalizedReversalAck,
	NormalizedTransactionState,
	PaymentProvider,
} from "../provider-registry";
import { ProviderCapability } from "../provider-registry";
import { stkAccountReference } from "../stk-receipt";

export const mapReversalResultCode = (
	resultCode: number,
): "SUCCEEDED" | "FAILED" => (resultCode === 0 ? "SUCCEEDED" : "FAILED");

export const mapStkQueryResult = (
	response: STKQueryResponse,
): TransactionStatus | null => {
	if (response.ResponseCode !== "0") return null;
	if (response.ResultCode === "0") return TransactionStatus.COMPLETED;
	if (DARAJA_STK_FINAL_FAILURE_CODES.has(response.ResultCode)) {
		return TransactionStatus.FAILED;
	}
	return null;
};

export const createDarajaProvider = (client: DarajaClient): PaymentProvider => {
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
		networks: [{ id: "mpesa", flow: "PUSH_PROMPT" }],
		routes: [
			{
				name: "stk_callback",
				method: "POST",
				path: "/payment_intents/callback",
			},
			{
				name: "c2b_validation",
				method: "POST",
				path: "/providers/daraja/c2b/validation",
			},
			{
				name: "c2b_confirmation",
				method: "POST",
				path: "/providers/daraja/c2b/confirmation",
			},
		],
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
		initiate: async ({ queues, delayMs }, intent) => {
			await enqueuePaymentInitiation(
				queues,
				{
					payment_intent_id: intent.id,
					provider: PaymentProviders.DARAJA,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					amount: intent.amount,
					currency: intent.currency,
					description: intent.description ?? undefined,
					account_reference: stkAccountReference(intent),
					initiation_attempt: initiationAttempt(intent),
				},
				delayMs ? { delay: delayMs } : undefined,
			);
		},
	};
};
