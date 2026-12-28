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
	postCreditNoteVatAdjustment,
	postLedgerGroup,
	refundSettledPosting,
	refundTaxPortion,
	withDeferredFirst,
	withRoundingReturned,
} from "@/core/ledger";
import {
	minorUnitsToStepUnits,
	providerAmountStep,
	quantizeToAmountStep,
	stepUnitsToMinorUnits,
} from "@/core/payments/money-scale";
import { findPaymentTransactionId } from "@/core/payments/payment-transaction";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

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
): number =>
	exactInteger(sums.find((group) => group.key === account)?.sum ?? 0);

const sumNetRevenue = (
	sums: ReadonlyArray<{ key: string | number; sum: number }>,
): number =>
	exactInteger(
		sumForAccount(sums, LedgerAccount.REVENUE) +
			sumForAccount(sums, LedgerAccount.DEFERRED_REVENUE),
	);

const capturedPaymentCredits = (adapter: DBAdapter, paymentIntentId: string) =>
	getAdapterOperations(adapter).sumBy("ledger_entries", "account", "amount", [
		{ field: "source_type", value: "payment_intent" },
		{ field: "source_id", value: stripPrefix(paymentIntentId) },
		{ field: "direction", value: LedgerDirection.CREDIT },
	]);

const refundTaxBasis = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntentId: string,
	excludeRefundId?: string,
) => {
	const capturedCredits = await capturedPaymentCredits(
		adapter,
		paymentIntentId,
	);
	const capturedTax = sumForAccount(capturedCredits, LedgerAccount.VAT_PAYABLE);
	const capturedGross = exactInteger(
		capturedTax +
			sumForAccount(capturedCredits, LedgerAccount.REVENUE) +
			sumForAccount(capturedCredits, LedgerAccount.CUSTOMER_RECEIVABLE),
	);
	const succeeded = (
		await internalAdapter.findRefundsByPaymentIntent(paymentIntentId)
	).filter(
		(sibling) =>
			sibling.status === RefundStatus.SUCCEEDED &&
			sibling.id !== excludeRefundId,
	);
	let previouslyRefundedTax = 0;
	let previouslyRefundedGross = 0;
	if (succeeded.length > 0) {
		const priorDebits = await getAdapterOperations(adapter).sumBy(
			"ledger_entries",
			"account",
			"amount",
			[
				{ field: "source_type", value: "refund" },
				{
					field: "source_id",
					value: succeeded.map((sibling) => sibling.id),
					operator: "in",
				},
				{ field: "direction", value: LedgerDirection.DEBIT },
			],
		);
		previouslyRefundedTax = sumForAccount(
			priorDebits,
			LedgerAccount.VAT_PAYABLE,
		);
		previouslyRefundedGross = exactInteger(
			previouslyRefundedTax + sumNetRevenue(priorDebits),
		);
	}
	const { findAll, sumBy } = getAdapterOperations(adapter);
	const adjustmentIds = (
		await findAll("customer_balance_transactions", [
			{ field: "payment_intent_id", value: stripPrefix(paymentIntentId) },
			{ field: "type", value: CustomerBalanceTransactionType.ADJUSTMENT },
		])
	).map((movement) => movement.id);
	if (adjustmentIds.length > 0) {
		const adjustmentLegs = (direction: LedgerDirection) =>
			sumBy("ledger_entries", "account", "amount", [
				{ field: "source_type", value: "customer_balance_transaction" },
				{ field: "source_id", value: adjustmentIds, operator: "in" },
				{ field: "direction", value: direction },
			]);
		const returned = await adjustmentLegs(LedgerDirection.DEBIT);
		const restored = await adjustmentLegs(LedgerDirection.CREDIT);
		const returnedTax =
			sumForAccount(returned, LedgerAccount.VAT_PAYABLE) -
			sumForAccount(restored, LedgerAccount.VAT_PAYABLE);
		previouslyRefundedTax = exactInteger(previouslyRefundedTax + returnedTax);
		previouslyRefundedGross = exactInteger(
			BigInt(previouslyRefundedGross) +
				BigInt(returnedTax) +
				BigInt(sumNetRevenue(returned)) -
				BigInt(sumNetRevenue(restored)),
		);
	}
	return {
		capturedTax,
		capturedGross,
		previouslyRefundedTax,
		previouslyRefundedGross,
		succeededAmount: succeeded.reduce(
			(sum, sibling) => exactInteger(sum + exactInteger(sibling.amount)),
			0,
		),
	};
};

export const lateCreditTax = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntentId: string,
	creditAmount: number,
): Promise<number> => {
	const basis = await refundTaxBasis(internalAdapter, adapter, paymentIntentId);
	if (basis.capturedTax <= 0) return 0;
	const inFlightTax = refundTaxPortion({
		refundAmount:
			(await sumRefundAmountHeld(internalAdapter, paymentIntentId)) -
			basis.succeededAmount,
		capturedGross: basis.capturedGross,
		capturedTax: basis.capturedTax,
		previouslyRefundedGross: basis.previouslyRefundedGross,
		previouslyRefundedTax: basis.previouslyRefundedTax,
	});
	return Math.min(
		creditAmount,
		Math.max(0, basis.capturedTax - basis.previouslyRefundedTax - inFlightTax),
	);
};

export const resolveRefundTaxPortion = async (
	refund: LedgerRefund,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	fromUnapplied = 0,
): Promise<number> => {
	const { sumBy, findAll, findOne } = getAdapterOperations(adapter);
	const basis = await refundTaxBasis(
		internalAdapter,
		adapter,
		refund.payment_intent_id,
		refund.id,
	);
	const { capturedTax, capturedGross } = basis;
	if (capturedTax <= 0) {
		return 0;
	}
	let { previouslyRefundedTax, previouslyRefundedGross } = basis;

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
		const creditedGross = exactInteger(
			BigInt(creditedTax) +
				BigInt(sumNetRevenue(reversed)) -
				BigInt(sumNetRevenue(restored)),
		);
		const invoice = await internalAdapter.findInvoiceById(
			paymentIntent!.invoice_id!,
		);
		const paidByOthers = Math.max(
			0,
			exactInteger(invoice?.amount_paid ?? 0) - capturedGross,
		);
		const weights = [capturedGross, paidByOthers];
		previouslyRefundedTax = exactInteger(
			previouslyRefundedTax +
				largestRemainderSplit(Math.max(0, creditedTax), weights)[0]!,
		);
		previouslyRefundedGross = exactInteger(
			previouslyRefundedGross +
				largestRemainderSplit(Math.max(0, creditedGross), weights)[0]!,
		);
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
	paymentRegistry?: PaymentContext["paymentRegistry"],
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
	const invoiceId = paymentIntent?.invoice_id
		? stripPrefix(paymentIntent.invoice_id)
		: null;
	const invoiceRow = invoiceId
		? await getAdapterOperations(adapter).findOne("invoices", [
				{ field: "id", value: invoiceId },
			])
		: null;
	const invoiceVatBasis = parseVatBasis(invoiceRow?.vat_basis);
	const tax =
		invoiceVatBasis === "accrual"
			? 0
			: await resolveRefundTaxPortion(
					refund,
					internalAdapter,
					adapter,
					fromUnapplied,
				);
	const settlementExcess = paymentRegistry?.configured
		? 0
		: await resolveReturnedSettlementExcess(
				refund,
				internalAdapter,
				providerAmountStep(
					paymentRegistry?.router(),
					refund.provider,
					refund.currency,
				),
			);
	const x402Payment = invoiceId
		? null
		: await getAdapterOperations(adapter).findOne("x402_payments", [
				{
					field: "payment_intent_id",
					value: stripPrefix(refund.payment_intent_id),
				},
			]);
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
		heldAsLiability:
			x402Payment?.status === "UNDELIVERED" && x402Payment.kept_at === null,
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
	if (invoiceVatBasis === "accrual" && invoiceId) {
		const creditNote = await getAdapterOperations(adapter).findOne(
			"credit_notes",
			[{ field: "refund_id", value: stripPrefix(refund.id) }],
		);
		if (creditNote && exactInteger(creditNote.tax) > 0) {
			await postCreditNoteVatAdjustment(adapter, {
				id: creditNote.id,
				invoice_id: invoiceId,
				tax: exactInteger(creditNote.tax),
				currency: refund.currency,
			});
		}
	}
};

export const resolveReversalStepUnits = async (
	refund: LedgerRefund,
	paymentIntentAmount: number,
	internalAdapter: InternalAdapter,
	step = providerAmountStep(undefined, refund.provider, refund.currency),
): Promise<number> => {
	const reversedStepUnits =
		await internalAdapter.sumReversedStepUnitsByPaymentIntent(
			refund.payment_intent_id,
			refund.id,
			step,
		);
	const remainingStepUnits =
		minorUnitsToStepUnits(paymentIntentAmount, step) - reversedStepUnits;
	const refundStepUnits =
		refund.amount <
		paymentIntentAmount - stepUnitsToMinorUnits(reversedStepUnits, step)
			? Math.floor(refund.amount / step)
			: minorUnitsToStepUnits(refund.amount, step);
	return Math.min(refundStepUnits, remainingStepUnits);
};

export const resolveReturnedSettlementExcess = async (
	refund: LedgerRefund,
	internalAdapter: InternalAdapter,
	step = providerAmountStep(undefined, refund.provider, refund.currency),
): Promise<number> => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	if (!paymentIntent) return 0;
	const reversed = stepUnitsToMinorUnits(
		await resolveReversalStepUnits(
			refund,
			paymentIntent.amount,
			internalAdapter,
			step,
		),
		step,
	);
	const capturedExcess =
		quantizeToAmountStep(paymentIntent.amount, step) - paymentIntent.amount;
	return Math.min(capturedExcess, Math.max(0, reversed - refund.amount));
};
