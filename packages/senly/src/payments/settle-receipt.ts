import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { postPaymentCapture } from "@/core/payments/capture";
import { recordIntentReceiptAllocation } from "@/core/payments/receipt-allocations";
import {
	assertConfirmedSettleCheck,
	type ConfirmedSettleCheck,
} from "@/core/payments/settle-check";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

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
	},
) => {
	assertConfirmedSettleCheck(input.check);
	return runWithTransaction(
		context.adapter,
		async () => {
			if (input.captured) {
				let settledAt = realClock.now();
				if (input.receiptId) {
					const receiptRow = await getAdapterOperations(
						context.adapter,
					).findOne("payment_receipts", [
						{ field: "id", value: stripPrefix(input.receiptId) },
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
				await recordIntentReceiptAllocation(context.adapter, {
					paymentIntentId: input.paymentIntent.id,
					receiptId: input.receiptId,
					attemptId: input.attemptId,
					amount: clearingAmount,
					currency: input.paymentIntent.currency,
					settledAt,
				});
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
