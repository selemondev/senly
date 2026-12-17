import { EventsEnum, Transaction, TransactionStatus } from "@senly/shared";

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

export const createStkPaymentTransaction = async (
	internalAdapter: InternalAdapter,
	paymentIntent: Pick<
		PaymentIntentResponse,
		"id" | "amount" | "currency" | "customer_id"
	>,
	references: { checkoutRequestId: string; providerReference: string },
	writer: { apiVersion: string; requestId?: string | null },
) => {
	const transaction = await internalAdapter.createTransaction({
		customer_id: paymentIntent.customer_id,
		payment_intent_id: paymentIntent.id,
		amount: paymentIntent.amount,
		currency: paymentIntent.currency,
		type: Transaction.PAYMENT,
		status: TransactionStatus.COMPLETED,
		provider: "DARAJA",
		provider_reference: references.providerReference,
		provider_metadata: { checkout_request_id: references.checkoutRequestId },
		description: `Daraja STK payment ${paymentIntent.id}`,
	});
	const event = await internalAdapter.createEvent({
		type: EventsEnum.TRANSACTION_CREATED,
		data: { transaction },
		object_type: "transaction",
		object_id: transaction.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.TRANSACTION_CREATED,
			`${"DARAJA"}:${references.checkoutRequestId}`,
		),
	});
	return { transaction, event };
};

export const recordStkPaymentTransaction = async (
	internalAdapter: InternalAdapter,
	paymentIntent: Pick<
		PaymentIntentResponse,
		"id" | "amount" | "currency" | "customer_id"
	>,
	checkoutRequestId: string,
	writer: { apiVersion: string; requestId?: string | null },
) => {
	if (await findPaymentTransactionId(internalAdapter, paymentIntent.id)) {
		return;
	}
	await createStkPaymentTransaction(
		internalAdapter,
		paymentIntent,
		{ checkoutRequestId, providerReference: checkoutRequestId },
		writer,
	);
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
