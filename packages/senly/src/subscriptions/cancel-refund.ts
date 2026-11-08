import { CodedError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";

import { KES_MINOR_UNITS_PER_SHILLING } from "@/core/payments/money-scale";

export const PRORATION_REFUND_NOT_AVAILABLE_MESSAGE =
	"No payment for the current period has a refundable cash balance. Cancel with refund: false to credit the unused time to the customer balance.";

export const prorationRefundNotAvailable = () =>
	new CodedError(
		PRORATION_REFUND_NOT_AVAILABLE_MESSAGE,
		"PRORATION_REFUND_NOT_AVAILABLE",
	);

export interface CancelRefundSource {
	paymentIntentId: string;
	provider: string;
	refundable: number;
	intentRemaining: number;
}

export interface CancelRefundSplit {
	refunds: Array<{ paymentIntentId: string; amount: number }>;
	refunded: number;
	toBalance: number;
}

export const splitCancelCredit = (
	credit: number,
	sources: CancelRefundSource[],
): CancelRefundSplit => {
	const refunds: CancelRefundSplit["refunds"] = [];
	let remaining = Math.max(0, credit);
	for (const source of sources) {
		if (remaining <= 0) break;
		const wanted = Math.min(remaining, source.refundable);
		const amount =
			wanted === source.intentRemaining ||
			source.provider !== PaymentProviders.DARAJA
				? wanted
				: wanted - (wanted % KES_MINOR_UNITS_PER_SHILLING);
		if (amount <= 0) continue;
		refunds.push({ paymentIntentId: source.paymentIntentId, amount });
		remaining -= amount;
	}
	const refunded = refunds.reduce((sum, refund) => sum + refund.amount, 0);
	return { refunds, refunded, toBalance: Math.max(0, credit) - refunded };
};
