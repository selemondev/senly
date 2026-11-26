import type { Currency } from "@senly/shared";
import {
	CustomerBalanceTransactionType,
	LedgerAccount,
	LedgerDirection,
	RefundStatus,
} from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	largestRemainderSplit,
	parseVatBasis,
	postLedgerGroup,
	refundSettledPosting,
	refundTaxPortion,
	withDeferredFirst,
	withRoundingReturned,
} from "@/core/ledger";
import {
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToShillings,
	quantizeToShillingMinorUnits,
	shillingsToMinorUnits,
} from "@/core/payments/money-scale";
import { findPaymentTransactionId } from "@/core/payments/payment-transaction";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type LedgerRefund = {
	id: string;
	amount: number;
	currency: Currency;
	provider: string;
	payment_intent_id: string;
};

const sumForAccount = (
	sums: ReadonlyArray<{ key: string | number; sum: number }>,
	account: LedgerAccount,
): number => sums.find((group) => group.key === account)?.sum ?? 0;

const sumNetRevenue = (
	sums: ReadonlyArray<{ key: string | number; sum: number }>,
): number =>
	sumForAccount(sums, LedgerAccount.REVENUE) +
	sumForAccount(sums, LedgerAccount.DEFERRED_REVENUE);

export const resolveRefundTaxPortion = async (
	refund: LedgerRefund,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	fromUnapplied = 0,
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
		capturedTax +
		sumForAccount(capturedCredits, LedgerAccount.REVENUE) +
		sumForAccount(capturedCredits, LedgerAccount.CUSTOMER_RECEIVABLE);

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
			previouslyRefundedTax + sumNetRevenue(priorDebits);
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
			creditedTax + sumNetRevenue(reversed) - sumNetRevenue(restored);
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
		refundAmount: refund.amount - fromUnapplied,
		capturedGross,
		capturedTax,
		previouslyRefundedGross,
		previouslyRefundedTax,
	});
};

export const resolveRefundUnapplied = async (
	refund: LedgerRefund,
	fromBalance: number,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
): Promise<number> => {
	const { sumBy } = getAdapterOperations(adapter);
	const heldCredits = await sumBy("ledger_entries", "account", "amount", [
		{ field: "source_type", value: "payment_intent" },
		{ field: "source_id", value: refund.payment_intent_id },
		{ field: "direction", value: LedgerDirection.CREDIT },
		{ field: "account", value: LedgerAccount.REFUNDS_PAYABLE },
	]);
	const held = sumForAccount(heldCredits, LedgerAccount.REFUNDS_PAYABLE);
	if (held <= 0) return 0;
	const priorRefundIds = (
		await internalAdapter.findRefundsByPaymentIntent(refund.payment_intent_id)
	)
		.filter(
			(sibling) =>
				sibling.status === RefundStatus.SUCCEEDED && sibling.id !== refund.id,
		)
		.map((sibling) => sibling.id);
	const returned =
		priorRefundIds.length === 0
			? []
			: await sumBy("ledger_entries", "account", "amount", [
					{ field: "source_type", value: "refund" },
					{ field: "source_id", value: priorRefundIds, operator: "in" },
					{ field: "direction", value: LedgerDirection.DEBIT },
					{ field: "account", value: LedgerAccount.REFUNDS_PAYABLE },
				]);
	const left = held - sumForAccount(returned, LedgerAccount.REFUNDS_PAYABLE);
	return Math.max(0, Math.min(left, refund.amount - fromBalance));
};

export const postSettledRefund = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refund: LedgerRefund,
	fromBalance: number,
): Promise<void> => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	const fromUnapplied = await resolveRefundUnapplied(
		refund,
		fromBalance,
		internalAdapter,
		adapter,
	);
	const tax = await resolveRefundTaxPortion(
		refund,
		internalAdapter,
		adapter,
		fromUnapplied,
	);
	const settlementExcess = await resolveReturnedSettlementExcess(
		refund,
		internalAdapter,
	);
	const invoiceId = paymentIntent?.invoice_id
		? stripPrefix(paymentIntent.invoice_id)
		: null;
	const invoiceRow = invoiceId
		? await getAdapterOperations(adapter).findOne("invoices", [
				{ field: "id", value: invoiceId },
			])
		: null;
	const invoiceVatBasis = parseVatBasis(invoiceRow?.vat_basis);
	const posting = refundSettledPosting({
		amount: refund.amount,
		currency: refund.currency,
		provider: refund.provider,
		tax,
		settlementExcess,
		fromBalance,
		fromUnapplied,
		vatInvoice: invoiceVatBasis !== null ? { vatBasis: invoiceVatBasis } : null,
		sourceId: refund.id,
		transactionId: await findPaymentTransactionId(
			internalAdapter,
			refund.payment_intent_id,
		),
	});
	await postLedgerGroup(
		adapter,
		invoiceId
			? await withDeferredFirst(
					adapter,
					{ invoiceId },
					await withRoundingReturned(
						adapter,
						invoiceId,
						posting,
						stripPrefix(refund.id),
					),
				)
			: posting,
	);
};

export const resolveReversalShillings = async (
	refund: LedgerRefund,
	paymentIntentAmount: number,
	internalAdapter: InternalAdapter,
): Promise<number> => {
	const reversedShillings =
		await internalAdapter.sumReversedShillingsByPaymentIntent(
			refund.payment_intent_id,
			refund.id,
		);
	const remainingShillings =
		minorUnitsToShillings(paymentIntentAmount) - reversedShillings;
	const refundShillings =
		refund.amount <
		paymentIntentAmount - shillingsToMinorUnits(reversedShillings)
			? Math.floor(refund.amount / KES_MINOR_UNITS_PER_SHILLING)
			: minorUnitsToShillings(refund.amount);
	return Math.min(refundShillings, remainingShillings);
};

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
