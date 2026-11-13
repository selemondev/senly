import {
	CustomerBalanceTransactionType,
	LedgerAccount,
	LedgerDirection,
	RefundStatus,
} from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { largestRemainderSplit, refundTaxPortion } from "@/core/ledger";
import {
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToUnits,
	quantizeToUnit,
	unitsToMinorUnits,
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
	const { sumBy, findAll, findOne } = getAdapterOperations(adapter);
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

	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	const creditNoteMovementIds = paymentIntent?.invoice_id
		? (
				await findAll("customer_balance_transactions", [
					{ field: "invoice_id", value: stripPrefix(paymentIntent.invoice_id) },
					{
						field: "type",
						value: [
							CustomerBalanceTransactionType.CREDIT_NOTE,
							CustomerBalanceTransactionType.CREDIT_NOTE_VOID,
						],
						operator: "in",
					},
				])
			).map((movement) => movement.id)
		: [];
	if (creditNoteMovementIds.length > 0) {
		const creditNoteLegs = (direction: LedgerDirection) =>
			sumBy("ledger_entries", "account", "amount", [
				{ field: "source_type", value: "customer_balance_transaction" },
				{ field: "source_id", value: creditNoteMovementIds, operator: "in" },
				{ field: "direction", value: direction },
			]);
		const reversed = await creditNoteLegs(LedgerDirection.DEBIT);
		const restored = await creditNoteLegs(LedgerDirection.CREDIT);
		const creditedTax =
			sumForAccount(reversed, LedgerAccount.VAT_PAYABLE) -
			sumForAccount(restored, LedgerAccount.VAT_PAYABLE);
		const creditedGross =
			creditedTax +
			sumForAccount(reversed, LedgerAccount.REVENUE) -
			sumForAccount(restored, LedgerAccount.REVENUE);
		const invoice = await internalAdapter.findInvoiceById(
			paymentIntent!.invoice_id!,
		);
		const paidByOthers = Math.max(
			0,
			Number(invoice?.amount_paid ?? 0) - capturedGross,
		);
		const weights = [capturedGross, paidByOthers];
		previouslyRefundedTax += largestRemainderSplit(
			Math.max(0, creditedTax),
			weights,
		)[0]!;
		previouslyRefundedGross += largestRemainderSplit(
			Math.max(0, creditedGross),
			weights,
		)[0]!;
	}

	const creditNote = await findOne("credit_notes", [
		{ field: "refund_id", value: stripPrefix(refund.id) },
	]);
	if (creditNote) {
		return Math.min(
			creditNote.tax,
			Math.max(0, capturedTax - previouslyRefundedTax),
		);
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
	unit: number = KES_MINOR_UNITS_PER_SHILLING,
): Promise<number> => {
	const reversedShillings =
		await internalAdapter.sumReversedShillingsByPaymentIntent(
			refund.payment_intent_id,
			refund.id,
			unit,
		);
	const remainingShillings =
		minorUnitsToUnits(paymentIntentAmount, unit) - reversedShillings;
	const refundShillings =
		refund.amount <
		paymentIntentAmount - unitsToMinorUnits(reversedShillings, unit)
			? Math.floor(refund.amount / unit)
			: minorUnitsToUnits(refund.amount, unit);
	return Math.min(refundShillings, remainingShillings);
};

export const resolveReturnedSettlementExcess = async (
	refund: LedgerRefund,
	internalAdapter: InternalAdapter,
	unit: number = KES_MINOR_UNITS_PER_SHILLING,
): Promise<number> => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	if (!paymentIntent) return 0;
	const reversed = unitsToMinorUnits(
		await resolveReversalShillings(
			refund,
			paymentIntent.amount,
			internalAdapter,
			unit,
		),
		unit,
	);
	const capturedExcess =
		quantizeToUnit(paymentIntent.amount, unit) - paymentIntent.amount;
	return Math.min(capturedExcess, Math.max(0, reversed - refund.amount));
};
