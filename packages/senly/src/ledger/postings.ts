import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { LedgerGroupInvalidError } from "./ledger-error";
import type { LedgerGroup } from "./ledger-writer";

interface CapturedPostingInput {
	/** Gross amount that moved on the rail (whole-shilling minor units). */
	amount: number;
	tax?: number;
	/** M-PESA collects a sub-shilling `amount` at the next whole shilling; the excess is the customer's money. */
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

const assertSettlementExcess = (
	settlementExcess: number,
	context: { sourceType: string; sourceId: string },
): void => {
	if (!Number.isInteger(settlementExcess) || settlementExcess < 0) {
		throw new LedgerGroupInvalidError(
			"Settlement excess must be a non-negative integer (minor units).",
			context,
		);
	}
};

/** Splits the capture so tax is never booked as revenue; the MPESA_CLEARING debit equals the cash M-PESA moved. */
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
	assertSettlementExcess(settlementExcess, {
		sourceType: "payment_intent",
		sourceId,
	});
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

/** Un-books tax as well as revenue so a refund leaves no phantom VAT_PAYABLE. */
export const refundSettledPosting = ({
	amount,
	tax = 0,
	settlementExcess = 0,
	sourceId,
	transactionId,
}: CapturedPostingInput): LedgerGroup => {
	assertTaxWithinGross(amount, tax, { sourceType: "refund", sourceId });
	assertSettlementExcess(settlementExcess, { sourceType: "refund", sourceId });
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
	if (settlementExcess > 0) {
		legs.push({
			account: LedgerAccount.CREDITS_LIABILITY,
			direction: LedgerDirection.DEBIT,
			amount: settlementExcess,
		});
	}
	legs.push({
		account: LedgerAccount.MPESA_CLEARING,
		direction: LedgerDirection.CREDIT,
		amount: amount + settlementExcess,
	});
	return {
		sourceType: "refund",
		sourceId,
		transactionId,
		description: "Settled payment refunded",
		legs,
	};
};

/** Granted credits are a deferred-revenue liability until consumed. */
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
