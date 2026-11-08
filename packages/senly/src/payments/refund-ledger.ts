import { LedgerAccount, LedgerDirection, RefundStatus } from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { refundTaxPortion } from "@/core/ledger";
import {
	minorUnitsToShillings,
	quantizeToShillingMinorUnits,
	shillingsToMinorUnits,
} from "@/core/payments/money-scale";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type LedgerRefund = { id: string; amount: number; payment_intent_id: string };

const sumForAccount = (
	sums: ReadonlyArray<{ key: string | number; sum: number }>,
	account: LedgerAccount,
): number => sums.find((group) => group.key === account)?.sum ?? 0;

export const resolveRefundTaxPortion = async (
	refund: LedgerRefund,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
): Promise<number> => {
	const { sumBy } = getAdapterOperations(adapter);
	const capturedCredits = await sumBy("ledger_entries", "account", "amount", [
		{ field: "source_type", value: "payment_intent" },
		{ field: "source_id", value: refund.payment_intent_id },
		{ field: "direction", value: LedgerDirection.CREDIT },
	]);
	const capturedTax = sumForAccount(capturedCredits, LedgerAccount.VAT_PAYABLE);
	if (capturedTax <= 0) {
		return 0;
	}
	const capturedGross =
		capturedTax + sumForAccount(capturedCredits, LedgerAccount.REVENUE);

	const siblingRefunds = await internalAdapter.findRefundsByPaymentIntent(
		refund.payment_intent_id,
	);
	const priorRefundIds = siblingRefunds
		.filter(
			(sibling) =>
				sibling.status === RefundStatus.SUCCEEDED && sibling.id !== refund.id,
		)
		.map((sibling) => sibling.id);

	let previouslyRefundedTax = 0;
	let previouslyRefundedGross = 0;
	if (priorRefundIds.length > 0) {
		const priorDebits = await sumBy("ledger_entries", "account", "amount", [
			{ field: "source_type", value: "refund" },
			{ field: "source_id", value: priorRefundIds, operator: "in" },
			{ field: "direction", value: LedgerDirection.DEBIT },
		]);
		previouslyRefundedTax = sumForAccount(
			priorDebits,
			LedgerAccount.VAT_PAYABLE,
		);
		previouslyRefundedGross =
			previouslyRefundedTax + sumForAccount(priorDebits, LedgerAccount.REVENUE);
	}

	return refundTaxPortion({
		refundAmount: refund.amount,
		capturedGross,
		capturedTax,
		previouslyRefundedGross,
		previouslyRefundedTax,
	});
};

export const resolveReversalShillings = async (
	refund: LedgerRefund,
	paymentIntentAmount: number,
	internalAdapter: InternalAdapter,
): Promise<number> =>
	Math.min(
		minorUnitsToShillings(refund.amount),
		minorUnitsToShillings(paymentIntentAmount) -
			(await internalAdapter.sumReversedShillingsByPaymentIntent(
				refund.payment_intent_id,
				refund.id,
			)),
	);

export const resolveReturnedSettlementExcess = async (
	refund: LedgerRefund,
	internalAdapter: InternalAdapter,
): Promise<number> => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	if (!paymentIntent) return 0;
	const reversed = shillingsToMinorUnits(
		await resolveReversalShillings(
			refund,
			paymentIntent.amount,
			internalAdapter,
		),
	);
	const capturedExcess =
		quantizeToShillingMinorUnits(paymentIntent.amount) - paymentIntent.amount;
	return Math.min(capturedExcess, Math.max(0, reversed - refund.amount));
};
