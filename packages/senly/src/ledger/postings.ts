import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { LedgerGroupInvalidError } from "./ledger-error";
import type { LedgerGroup } from "./ledger-writer";

interface CapturedPostingInput {
	/** Gross amount that moved on the rail (whole-shilling minor units). */
	amount: number;
	/**
	 * Tax portion of `amount` owed to KRA, split into VAT_PAYABLE. Defaults to 0
	 * (no linked invoice / zero-rated), which keeps the classic two-leg posting.
	 */
	tax?: number;
	/**
	 * Whole-shilling over-collection (settlement-difference policy): M-PESA settles
	 * only whole shillings, so a sub-shilling internal `amount` is physically
	 * collected at the ceil'd shilling. The extra cents are the customer's money,
	 * not revenue, so they are booked as a customer credit (CREDITS_LIABILITY)
	 * rather than dropped — keeping the ledger's cash side equal to what actually
	 * moved. Defaults to 0 (whole-shilling amount → nothing collected in excess).
	 * The original `amount`/`tax` split is never altered.
	 */
	settlementExcess?: number;
	sourceId: string;
	transactionId?: string;
}

interface GrantPostingInput {
	amount: number;
	sourceId: string;
}

const assertTaxWithinGross = (
	amount: number,
	tax: number,
	context: { sourceType: string; sourceId: string },
): void => {
	if (!Number.isInteger(amount) || amount < 0) {
		throw new LedgerGroupInvalidError(
			"Posting gross amount must be a non-negative integer (minor units).",
			context,
		);
	}
	if (!Number.isInteger(tax) || tax < 0 || tax > amount) {
		throw new LedgerGroupInvalidError(
			"Posting tax must be a non-negative integer not exceeding the gross amount.",
			context,
		);
	}
};

/**
 * Cash captured from a customer via M-PESA, split so tax is never booked as
 * the merchant's revenue (merchant-ledger.md §3a, invariant I-TAX):
 *   DEBIT  MPESA_CLEARING     (gross the merchant received — amount + excess)
 *   CREDIT REVENUE            (revenue, net of tax — omitted if net is 0)
 *   CREDIT VAT_PAYABLE        (tax owed to KRA — omitted if tax is 0)
 *   CREDIT CREDITS_LIABILITY  (whole-shilling over-collection — omitted if 0)
 * With `tax = 0` and `settlementExcess = 0` this is the classic two-leg capture.
 * The MPESA_CLEARING debit equals the cash M-PESA actually moved (which is always
 * a whole-shilling multiple), so the ledger's cash side never understates receipts.
 */
export const paymentCapturedPosting = ({
	amount,
	tax = 0,
	settlementExcess = 0,
	sourceId,
	transactionId,
}: CapturedPostingInput): LedgerGroup => {
	assertTaxWithinGross(amount, tax, {
		sourceType: "payment_intent",
		sourceId,
	});
	if (!Number.isInteger(settlementExcess) || settlementExcess < 0) {
		throw new LedgerGroupInvalidError(
			"Settlement excess must be a non-negative integer (minor units).",
			{ sourceType: "payment_intent", sourceId },
		);
	}
	const net = amount - tax;
	const grossReceived = amount + settlementExcess;
	const legs: LedgerGroup["legs"] = [
		{
			account: LedgerAccount.MPESA_CLEARING,
			direction: LedgerDirection.DEBIT,
			amount: grossReceived,
		},
	];
	if (net > 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
			direction: LedgerDirection.CREDIT,
			amount: net,
		});
	}
	if (tax > 0) {
		legs.push({
			account: LedgerAccount.VAT_PAYABLE,
			direction: LedgerDirection.CREDIT,
			amount: tax,
		});
	}
	if (settlementExcess > 0) {
		legs.push({
			account: LedgerAccount.CREDITS_LIABILITY,
			direction: LedgerDirection.CREDIT,
			amount: settlementExcess,
		});
	}
	return {
		sourceType: "payment_intent",
		sourceId,
		transactionId,
		description: "M-PESA payment captured",
		legs,
	};
};

/**
 * Reversal of previously captured, settled funds when a refund is paid out —
 * the mirror of `paymentCapturedPosting`, un-booking revenue AND tax so no
 * phantom VAT_PAYABLE is left behind (merchant-ledger.md §3c):
 *   DEBIT  REVENUE         (revenue given back — omitted if net is 0)
 *   DEBIT  VAT_PAYABLE     (tax un-booked — omitted if tax is 0)
 *   CREDIT MPESA_CLEARING  (gross leaving the clearing account)
 */
export const refundSettledPosting = ({
	amount,
	tax = 0,
	sourceId,
	transactionId,
}: CapturedPostingInput): LedgerGroup => {
	assertTaxWithinGross(amount, tax, { sourceType: "refund", sourceId });
	const net = amount - tax;
	const legs: LedgerGroup["legs"] = [];
	if (net > 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
			direction: LedgerDirection.DEBIT,
			amount: net,
		});
	}
	if (tax > 0) {
		legs.push({
			account: LedgerAccount.VAT_PAYABLE,
			direction: LedgerDirection.DEBIT,
			amount: tax,
		});
	}
	legs.push({
		account: LedgerAccount.MPESA_CLEARING,
		direction: LedgerDirection.CREDIT,
		amount,
	});
	return {
		sourceType: "refund",
		sourceId,
		transactionId,
		description: "Settled payment refunded",
		legs,
	};
};

/**
 * Credits granted to a customer, held as a deferred-revenue style liability
 * until consumed:
 *   DEBIT  REVENUE            (revenue deferred)
 *   CREDIT CREDITS_LIABILITY  (obligation to honor the granted credits)
 */
export const creditsGrantedPosting = ({
	amount,
	sourceId,
}: GrantPostingInput): LedgerGroup => ({
	sourceType: "credit_grant",
	sourceId,
	description: "Customer credits granted",
	legs: [
		{
			account: LedgerAccount.REVENUE,
			direction: LedgerDirection.DEBIT,
			amount,
		},
		{
			account: LedgerAccount.CREDITS_LIABILITY,
			direction: LedgerDirection.CREDIT,
			amount,
		},
	],
});
