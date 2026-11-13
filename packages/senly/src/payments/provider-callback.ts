import { ApiError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import type { PaymentProvider as ProviderId } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { hashProviderPayload } from "@/core/providers/provider-events";
import { enqueuePaymentCallback } from "@/core/queue/queues/jobs";
import type { PaymentContext } from "@/core/types/context";

import type { ProviderCallbackRequest } from "./provider-registry";

export type ProviderCallbackIntake =
	| { matched: true; paymentIntentId: string; queuedJobId: string | undefined }
	| { matched: false; reason: "not_a_payment_result" | "unknown_payment" };

type IntakeContext = Pick<
	PaymentContext,
	| "internalAdapter"
	| "internalQueues"
	| "paymentRegistry"
	| "options"
	| "logger"
>;

export const ingestProviderCallback = async (
	context: IntakeContext,
	providerId: ProviderId,
	request: ProviderCallbackRequest,
): Promise<ProviderCallbackIntake> => {
	if (providerId === PaymentProviders.DARAJA) {
		throw new ApiError(
			"Daraja callbacks arrive through the Daraja routes",
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			400,
		);
	}
	const provider = context.paymentRegistry.resolve(providerId);
	if (!provider.verifyCallback || !provider.parseCallback) {
		throw new ApiError(
			`Provider ${providerId} does not support payment callbacks`,
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			400,
		);
	}
	if (!context.internalQueues) {
		throw new ApiError(
			"Payment queues are not configured",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}

	const verification = await provider.verifyCallback(context, request);
	const parsed = provider.parseCallback(request);
	if (!parsed) return { matched: false, reason: "not_a_payment_result" };

	const paymentIntentId =
		parsed.paymentIntentId ?? verification?.attestedIntentId;
	const intent = paymentIntentId
		? await context.internalAdapter.findPaymentIntentById(
				stripPrefix(paymentIntentId),
			)
		: await context.internalAdapter.findPaymentIntentByProviderTransactionId(
				parsed.providerTransactionId,
			);
	if (!intent || intent.provider !== providerId) {
		return { matched: false, reason: "unknown_payment" };
	}

	const job = await enqueuePaymentCallback(
		context.internalQueues,
		{
			provider: providerId,
			provider_account_id: provider.accountId,
			payment_intent_id: intent.id,
			provider_transaction_id: parsed.providerTransactionId,
			provider_event_id: parsed.providerEventId,
			provider_event_payload_hash: hashProviderPayload(parsed.raw),
			provider_receipt_number: parsed.providerReceiptNumber ?? undefined,
			amount: parsed.amount ?? undefined,
			result_code: parsed.resultCode,
			result_description: parsed.resultDescription,
		},
		{ deduplication: { id: `${providerId}:${parsed.providerEventId}` } },
	);
	return { matched: true, paymentIntentId: intent.id, queuedJobId: job.id };
};
