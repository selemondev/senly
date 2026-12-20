import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { postPaymentCapture } from "@/core/payments/capture";
import {
	recordIntentReceiptAllocation,
	recordReceiptAllocation,
} from "@/core/payments/receipt-allocations";
import {
	assertConfirmedSettleCheck,
	type ConfirmedSettleCheck,
} from "@/core/payments/settle-check";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

export const lockReceiptPaymentOwners = async (
	internalAdapter: InternalAdapter,
	intent: PaymentIntentResponse | null,
) => {
	if (intent?.invoice_id) {
		await internalAdapter.lockInvoiceWithOwners(intent.invoice_id);
	} else if (intent?.customer_id) {
		await internalAdapter.lockCustomer(intent.customer_id);
	}
};

export const settleReceipt = (
	context: Pick<
		PaymentContext,
		"adapter" | "internalAdapter" | "options" | "logger" | "version"
	> &
		Partial<Pick<PaymentContext, "paymentRegistry">>,
	input: {
		check: ConfirmedSettleCheck;
		paymentIntent: PaymentIntentResponse;
		captured: boolean;
		requestId: string;
		receiptId?: string | null;
		attemptId?: string | null;
		receiptAllocations?: readonly { receiptId: string; amount: number }[];
	},
) => {
	assertConfirmedSettleCheck(input.check);
	return runWithTransaction(
		context.adapter,
		async () => {
			if (input.captured) {
				let settledAt = realClock.now();
				const firstReceiptId =
					input.receiptAllocations?.[0]?.receiptId ?? input.receiptId;
				if (firstReceiptId) {
					const receiptRow = await getAdapterOperations(
						context.adapter,
					).findOne("payment_receipts", [
						{ field: "id", value: stripPrefix(firstReceiptId) },
					]);
					if (receiptRow?.settled_at) {
						settledAt = receiptRow.settled_at;
					}
				}
				const { clearingAmount } = await postPaymentCapture(
					context.adapter,
					context.internalAdapter,
					context,
					input.paymentIntent,
					settledAt,
				);
				if (input.receiptAllocations && input.receiptAllocations.length > 0) {
					for (const allocation of input.receiptAllocations) {
						if (allocation.amount <= 0) continue;
						await recordReceiptAllocation(context.adapter, {
							receiptId: allocation.receiptId,
							paymentIntentId: input.paymentIntent.id,
							attemptId: input.attemptId,
							amount: allocation.amount,
							currency: input.paymentIntent.currency,
							settledAt,
						});
					}
				} else {
					await recordIntentReceiptAllocation(context.adapter, {
						paymentIntentId: input.paymentIntent.id,
						receiptId: input.receiptId,
						attemptId: input.attemptId,
						amount: clearingAmount,
						currency: input.paymentIntent.currency,
						settledAt,
					});
				}
			}
			return applySucceededPaymentToInvoice(
				context.internalAdapter,
				input.paymentIntent,
				{
					apiVersion: context.version,
					requestId: input.requestId,
					refundUnapplied: input.captured,
					paymentRegistry: context.paymentRegistry,
				},
			);
		},
		{ requireTransaction: true },
	);
};
