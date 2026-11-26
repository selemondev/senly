import { runWithTransaction } from "@/core/context";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { postPaymentCapture } from "@/core/payments/capture";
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
	},
) => {
	assertConfirmedSettleCheck(input.check);
	return runWithTransaction(
		context.adapter,
		async () => {
			if (input.captured) {
				await postPaymentCapture(
					context.adapter,
					context.internalAdapter,
					context,
					input.paymentIntent,
				);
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
