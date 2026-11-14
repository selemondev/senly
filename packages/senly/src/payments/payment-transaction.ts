import {
	EventsEnum,
	PaymentProviders,
	Transaction,
	TransactionStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { stripPrefix } from "@/core/db/utils";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

export const findPaymentTransactionId = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
): Promise<string | undefined> => {
	const payment = (
		await internalAdapter.findTransactionsByPaymentIntent(
			stripPrefix(paymentIntentId),
		)
	).find((transaction) => transaction.type === Transaction.PAYMENT);
	return payment ? stripPrefix(payment.id) : undefined;
};

export const recordStkPaymentTransaction = async (
	internalAdapter: InternalAdapter,
	paymentIntent: Pick<PaymentIntentResponse, "id" | "amount" | "customer_id">,
	checkoutRequestId: string,
	writer: { apiVersion: string; requestId?: string | null },
) => {
	if (await findPaymentTransactionId(internalAdapter, paymentIntent.id)) {
		return;
	}
	const transaction = await internalAdapter.createTransaction({
		customer_id: paymentIntent.customer_id,
		payment_intent_id: paymentIntent.id,
		amount: paymentIntent.amount,
		type: Transaction.PAYMENT,
		status: TransactionStatus.COMPLETED,
		payment_provider: PaymentProviders.DARAJA,
		provider_reference: checkoutRequestId,
		provider_metadata: { checkout_request_id: checkoutRequestId },
		description: `Daraja STK payment ${paymentIntent.id}`,
	});
	await internalAdapter.createEvent({
		type: EventsEnum.TRANSACTION_CREATED,
		data: { transaction },
		object_type: "transaction",
		object_id: transaction.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.TRANSACTION_CREATED,
			`${PaymentProviders.DARAJA}:${checkoutRequestId}`,
		),
	});
};

export const adoptReceiptAsTransactionReference = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	receipt: string,
) => {
	const payment = (
		await internalAdapter.findTransactionsByPaymentIntent(
			stripPrefix(paymentIntentId),
		)
	).find((transaction) => transaction.type === Transaction.PAYMENT);
	if (!payment || payment.provider_reference === receipt) return;
	if (await internalAdapter.findTransactionByProviderReference(receipt)) return;
	await internalAdapter.replaceTransactionProviderReference(
		stripPrefix(payment.id),
		payment.provider_reference,
		receipt,
	);
};
