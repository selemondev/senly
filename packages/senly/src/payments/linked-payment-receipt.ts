import { EventsEnum } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { toPaymentReceiptResponse } from "@/core/payments/credit-payment-receipt";
import type { EventResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentReceiptRecord,
} from "@/core/types/context";

export const announceLinkedPaymentReceipt = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findEventByIdempotencyKey" | "findPaymentIntentById" | "createEvent"
	>,
	receipt: PaymentReceiptRecord,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<EventResponse | null> => {
	if (!receipt.payment_intent_id) return null;
	const receiptId = addPrefix("payment_receipts", receipt.id);
	const announced = await internalAdapter.findEventByIdempotencyKey(
		generateEventIdempotencyKey(
			EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
			receiptId,
		),
	);
	if (!announced) return null;
	const intent = await internalAdapter.findPaymentIntentById(
		receipt.payment_intent_id,
	);
	const paymentReceipt = toPaymentReceiptResponse(receipt, {
		fundsBalance: false,
		customerId: intent?.customer_id ? stripPrefix(intent.customer_id) : null,
	});
	const idempotencyKey = generateEventIdempotencyKey(
		EventsEnum.PAYMENT_RECEIPT_LINKED,
		paymentReceipt.id,
	);
	const existing =
		await internalAdapter.findEventByIdempotencyKey(idempotencyKey);
	if (existing) return existing;
	return internalAdapter.createEvent({
		type: EventsEnum.PAYMENT_RECEIPT_LINKED,
		data: { payment_receipt: paymentReceipt },
		object_type: "payment_receipt",
		object_id: paymentReceipt.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: idempotencyKey,
	});
};
