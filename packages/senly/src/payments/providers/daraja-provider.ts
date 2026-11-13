import { PaymentProviders, TransactionStatus } from "@senly/shared";

import { verifyDarajaCallbackSource } from "@/core/providers/daraja/callback-verification";
import { parseStkCallbackBody } from "@/core/providers/daraja/contracts";
import {
	buildDarajaStkEventFingerprint,
	DARAJA_PROVIDER_ACCOUNT_ID,
} from "@/core/providers/daraja/idempotency";
import { darajaCallbackEnvelope } from "@/core/providers/daraja/process";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "@/core/providers/daraja/stk-result-codes";
import type {
	DarajaClient,
	STKQueryResponse,
} from "@/core/providers/daraja/types";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";

import { initiationAttempt } from "../initiation-attempt";
import { DARAJA_PROFILE } from "../provider-profile";
import type {
	NormalizedRefundAck,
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

export const darajaResultCode = (resultCode: string): number | string => {
	const trimmed = resultCode.trim();
	return /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
};

export const createDarajaProvider = (client: DarajaClient): PaymentProvider => {
	const capabilities: readonly ProviderCapability[] = [
		ProviderCapability.INITIATE_PUSH,
		ProviderCapability.COLLECT_C2B,
		ProviderCapability.QUERY_STATUS,
		ProviderCapability.REFUND,
		ProviderCapability.REGISTER_CALLBACKS,
	];
	const capabilitySet = new Set(capabilities);

	return {
		id: PaymentProviders.DARAJA,
		displayName: "M-PESA",
		accountId: DARAJA_PROFILE.accountId,
		clearingAccount: DARAJA_PROFILE.clearingAccount,
		amounts: DARAJA_PROFILE.amounts,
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
		failureCode: ({ raw }) =>
			raw && typeof raw === "object" && "ResultCode" in raw
				? darajaResultCode(String(raw.ResultCode))
				: null,
		verifyCallback: (context, { body, url, sourceIp }) =>
			verifyDarajaCallbackSource(context, { body, url, sourceIp }),
		parseCallback: ({ body }) => {
			if (darajaCallbackEnvelope(body) !== "stk") return null;
			const callback = parseStkCallbackBody(body);
			return {
				providerTransactionId: callback.checkout_request_id,
				paymentIntentId: null,
				providerEventId: buildDarajaStkEventFingerprint(callback),
				providerReceiptNumber: callback.provider_receipt_number ?? null,
				resultCode: callback.result_code,
				resultDescription: callback.result_desc,
				amount: callback.amount ?? null,
				raw: { ...callback, callback: body as Record<string, unknown> },
			};
		},
		refund: async ({ providerTransactionId, amount, remarks, occasion }) => {
			const response = await client.reversalRequest({
				transaction_id: providerTransactionId,
				amount,
				remarks,
				occasion,
			});
			const ack: NormalizedRefundAck = {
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
