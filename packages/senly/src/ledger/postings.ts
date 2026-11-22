import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { LedgerGroupInvalidError } from "./ledger-error";
import type { LedgerGroup } from "./ledger-writer";

interface CapturedPostingInput {
	amount: number;
	tax?: number;
	settlementExcess?: number;
	applied?: number;
	sourceId: string;
	transactionId?: string;
}

interface RefundPostingInput {
	amount: number;
	tax?: number;
	settlementExcess?: number;
	fromBalance?: number;
	fromUnapplied?: number;
	sourceId: string;
	transactionId?: string;
}

interface BalanceFundedPostingInput {
	amount: number;
	settlementExcess?: number;
	sourceId: string;
	transactionId?: string;
}

interface GrantPostingInput {
	amount: number;
	sourceId: string;
}

interface TaxedBalancePostingInput {
	amount: number;
	tax: number;
	sourceId: string;
}

const CUSTOMER_BALANCE_SOURCE = "customer_balance_transaction";
const INVOICE_SOURCE = "invoice";
const INVOICE_VOID_SOURCE = "invoice_void";
const REVENUE_RECOGNITION_SOURCE = "revenue_recognition";
const CREDIT_NOTE_SOURCE = "credit_note";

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

export const paymentCapturedPosting = ({
	amount,
	tax = 0,
	settlementExcess = 0,
	applied,
	sourceId,
	transactionId,
}: CapturedPostingInput): LedgerGroup => {
	const context = { sourceType: "payment_intent", sourceId };
	const appliedAmount = applied ?? amount;
	if (appliedAmount > amount) {
		throw new LedgerGroupInvalidError(
			"The amount applied to an invoice cannot exceed the payment amount.",
			context,
		);
	}
	assertTaxWithinGross(appliedAmount, tax, context);
	assertSettlementExcess(settlementExcess, context);
	const net = appliedAmount - tax;
	const unapplied = amount - appliedAmount;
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
			account:
				applied === undefined
					? LedgerAccount.REVENUE
					: LedgerAccount.CUSTOMER_RECEIVABLE,
			direction: LedgerDirection.CREDIT,
			amount: net,
		});
	}
	if (unapplied > 0) {
		legs.push({
			account: LedgerAccount.REFUNDS_PAYABLE,
			direction: LedgerDirection.CREDIT,
			amount: unapplied,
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

const assertPositiveAmount = (
	amount: number,
	context: { sourceType: string; sourceId: string },
): void => {
	if (!Number.isInteger(amount) || amount <= 0) {
		throw new LedgerGroupInvalidError(
			"Posting amount must be a positive integer (minor units).",
			context,
		);
	}
};

export const refundSettledPosting = ({
	amount,
	tax = 0,
	settlementExcess = 0,
	fromBalance = 0,
	fromUnapplied = 0,
	sourceId,
	transactionId,
}: RefundPostingInput): LedgerGroup => {
	const context = { sourceType: "refund", sourceId };
	if (
		!Number.isInteger(fromBalance) ||
		fromBalance < 0 ||
		fromBalance > amount
	) {
		throw new LedgerGroupInvalidError(
			"Refund balance portion must be an integer between 0 and the refund amount.",
			context,
		);
	}
	if (
		!Number.isInteger(fromUnapplied) ||
		fromUnapplied < 0 ||
		fromUnapplied > amount - fromBalance
	) {
		throw new LedgerGroupInvalidError(
			"Refund unapplied portion must be an integer between 0 and the refund amount left after the balance portion.",
			context,
		);
	}
	assertTaxWithinGross(amount - fromBalance - fromUnapplied, tax, context);
	assertSettlementExcess(settlementExcess, context);
	const net = amount - fromBalance - fromUnapplied - tax;
	const legs: LedgerGroup["legs"] = [];
	if (fromBalance > 0) {
		legs.push({
			account: LedgerAccount.CUSTOMER_BALANCE,
			direction: LedgerDirection.DEBIT,
			amount: fromBalance,
		});
	}
	if (fromUnapplied > 0) {
		legs.push({
			account: LedgerAccount.REFUNDS_PAYABLE,
			direction: LedgerDirection.DEBIT,
			amount: fromUnapplied,
		});
	}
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

export const balanceFundedPosting = ({
	amount,
	settlementExcess = 0,
	sourceId,
	transactionId,
}: BalanceFundedPostingInput): LedgerGroup => {
	const context = { sourceType: "payment_intent", sourceId };
	assertPositiveAmount(amount, context);
	assertSettlementExcess(settlementExcess, context);
	const legs: LedgerGroup["legs"] = [
		{
			account: LedgerAccount.MPESA_CLEARING,
			direction: LedgerDirection.DEBIT,
			amount: amount + settlementExcess,
		},
		{
			account: LedgerAccount.CUSTOMER_BALANCE,
			direction: LedgerDirection.CREDIT,
			amount,
		},
	];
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
		description: "M-PESA payment credited to customer balance",
		legs,
	};
};

const revenueAndTaxLegs = (
	amount: number,
	tax: number,
	direction: LedgerDirection,
	netAccount: LedgerAccount,
): LedgerGroup["legs"] => {
	const legs: LedgerGroup["legs"] = [];
	if (amount - tax > 0) {
		legs.push({
			account: netAccount,
			direction,
			amount: amount - tax,
		});
	}
	if (tax > 0) {
		legs.push({ account: LedgerAccount.VAT_PAYABLE, direction, amount: tax });
	}
	return legs;
};

const taxedBalancePosting = (
	{ amount, tax, sourceId }: TaxedBalancePostingInput,
	balanceDirection: LedgerDirection,
	description: string,
	netAccount: LedgerAccount = LedgerAccount.REVENUE,
): LedgerGroup => {
	const context = { sourceType: CUSTOMER_BALANCE_SOURCE, sourceId };
	assertPositiveAmount(amount, context);
	assertTaxWithinGross(amount, tax, context);
	const balanceLeg = {
		account: LedgerAccount.CUSTOMER_BALANCE,
		direction: balanceDirection,
		amount,
	};
	const otherLegs = revenueAndTaxLegs(
		amount,
		tax,
		balanceDirection === LedgerDirection.CREDIT
			? LedgerDirection.DEBIT
			: LedgerDirection.CREDIT,
		netAccount,
	);
	return {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
		description,
		legs:
			balanceDirection === LedgerDirection.DEBIT
				? [balanceLeg, ...otherLegs]
				: [...otherLegs, balanceLeg],
	};
};

export const prorationCreditedPosting = ({
	amount,
	tax,
	sourceId,
}: TaxedBalancePostingInput): LedgerGroup => {
	const context = { sourceType: CUSTOMER_BALANCE_SOURCE, sourceId };
	assertPositiveAmount(amount, context);
	if (!Number.isInteger(tax)) {
		throw new LedgerGroupInvalidError(
			"Proration VAT must be an integer (minor units).",
			context,
		);
	}
	const legs: LedgerGroup["legs"] = [];
	for (const [account, signed] of [
		[LedgerAccount.REVENUE, amount - tax],
		[LedgerAccount.VAT_PAYABLE, tax],
	] as const) {
		if (signed !== 0) {
			legs.push({
				account,
				direction: signed > 0 ? LedgerDirection.DEBIT : LedgerDirection.CREDIT,
				amount: Math.abs(signed),
			});
		}
	}
	legs.push({
		account: LedgerAccount.CUSTOMER_BALANCE,
		direction: LedgerDirection.CREDIT,
		amount,
	});
	return {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
		description: "Proration credit moved to customer balance",
		legs,
	};
};

export const balanceAppliedPosting = (
	input: TaxedBalancePostingInput,
): LedgerGroup =>
	taxedBalancePosting(
		input,
		LedgerDirection.DEBIT,
		"Customer balance applied to invoice",
		LedgerAccount.CUSTOMER_RECEIVABLE,
	);

export const balanceReturnedPosting = (
	input: TaxedBalancePostingInput,
): LedgerGroup =>
	taxedBalancePosting(
		input,
		LedgerDirection.CREDIT,
		"Applied customer balance returned from voided invoice",
	);

export const creditNoteCreditedPosting = (
	input: TaxedBalancePostingInput,
): LedgerGroup =>
	taxedBalancePosting(
		input,
		LedgerDirection.CREDIT,
		"Credit note credited to customer balance",
	);

export const creditNoteVoidedPosting = (
	input: TaxedBalancePostingInput,
): LedgerGroup =>
	taxedBalancePosting(
		input,
		LedgerDirection.DEBIT,
		"Voided credit note taken back from customer balance",
	);

export const creditsGrantedPosting = ({
	amount,
	sourceId,
}: GrantPostingInput): LedgerGroup =>
	taxedBalancePosting(
		{ amount, tax: 0, sourceId },
		LedgerDirection.CREDIT,
		"Customer balance granted",
	);

export const darajaCreditedToBalancePosting = ({
	amount,
	sourceId,
}: GrantPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
	});
	return {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
		description: "M-PESA prompt payment credited to customer balance",
		legs: [
			{
				account: LedgerAccount.MPESA_CLEARING,
				direction: LedgerDirection.DEBIT,
				amount,
			},
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.CREDIT,
				amount,
			},
		],
	};
};

export const creditsDebitedPosting = ({
	amount,
	sourceId,
}: GrantPostingInput): LedgerGroup =>
	taxedBalancePosting(
		{ amount, tax: 0, sourceId },
		LedgerDirection.DEBIT,
		"Customer balance debited",
	);

export const refundReclaimedPosting = ({
	amount,
	sourceId,
}: GrantPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
	});
	return {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
		description:
			"Returned refund balance reclaimed after M-PESA paid the refund",
		legs: [
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.DEBIT,
				amount,
			},
			{
				account: LedgerAccount.MPESA_CLEARING,
				direction: LedgerDirection.CREDIT,
				amount,
			},
		],
	};
};

interface InvoiceFinalizedPostingInput {
	receivable: number;
	revenue: number;
	deferred: number;
	sourceId: string;
}

interface InvoiceAmountPostingInput {
	amount: number;
	sourceId: string;
}

export const invoiceFinalizedPosting = ({
	receivable,
	revenue,
	deferred,
	sourceId,
}: InvoiceFinalizedPostingInput): LedgerGroup => {
	const context = { sourceType: INVOICE_SOURCE, sourceId };
	assertPositiveAmount(receivable, context);
	if (
		!Number.isInteger(revenue) ||
		!Number.isInteger(deferred) ||
		revenue < 0 ||
		deferred < 0 ||
		revenue + deferred !== receivable
	) {
		throw new LedgerGroupInvalidError(
			"Invoice revenue and deferred revenue must be non-negative integers that add up to the receivable.",
			context,
		);
	}
	const legs: LedgerGroup["legs"] = [
		{
			account: LedgerAccount.CUSTOMER_RECEIVABLE,
			direction: LedgerDirection.DEBIT,
			amount: receivable,
		},
	];
	if (revenue > 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
			direction: LedgerDirection.CREDIT,
			amount: revenue,
		});
	}
	if (deferred > 0) {
		legs.push({
			account: LedgerAccount.DEFERRED_REVENUE,
			direction: LedgerDirection.CREDIT,
			amount: deferred,
		});
	}
	return {
		sourceType: INVOICE_SOURCE,
		sourceId,
		description: "Invoice finalized",
		legs,
	};
};

export const revenueRecognizedPosting = ({
	amount,
	sourceId,
}: InvoiceAmountPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, {
		sourceType: REVENUE_RECOGNITION_SOURCE,
		sourceId,
	});
	return {
		sourceType: REVENUE_RECOGNITION_SOURCE,
		sourceId,
		description: "Deferred revenue recognized",
		legs: [
			{
				account: LedgerAccount.DEFERRED_REVENUE,
				direction: LedgerDirection.DEBIT,
				amount,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.CREDIT,
				amount,
			},
		],
	};
};

const receivableAgainstRevenuePosting = (
	{ amount, sourceId }: InvoiceAmountPostingInput,
	sourceType: string,
	description: string,
	receivableDirection: LedgerDirection,
): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType, sourceId });
	const revenueDirection =
		receivableDirection === LedgerDirection.CREDIT
			? LedgerDirection.DEBIT
			: LedgerDirection.CREDIT;
	return {
		sourceType,
		sourceId,
		description,
		legs: [
			{
				account: LedgerAccount.REVENUE,
				direction: revenueDirection,
				amount,
			},
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: receivableDirection,
				amount,
			},
		],
	};
};

export const invoiceVoidedPosting = (
	input: InvoiceAmountPostingInput,
): LedgerGroup =>
	receivableAgainstRevenuePosting(
		input,
		INVOICE_VOID_SOURCE,
		"Unpaid invoice amount reversed on void",
		LedgerDirection.CREDIT,
	);

export const creditNoteReducedPosting = (
	input: InvoiceAmountPostingInput,
): LedgerGroup =>
	receivableAgainstRevenuePosting(
		input,
		CREDIT_NOTE_SOURCE,
		"Credit note reduced the amount due",
		LedgerDirection.CREDIT,
	);

export const creditNoteReductionVoidedPosting = (
	input: InvoiceAmountPostingInput,
): LedgerGroup =>
	receivableAgainstRevenuePosting(
		input,
		CREDIT_NOTE_SOURCE,
		"Voided credit note restored the amount due",
		LedgerDirection.DEBIT,
	);

export const PAYOUT_SOURCE = "payout";

export const PAYOUT_FEE_SOURCE = "payout_fee";

export const payoutSettledPosting = ({
	amount,
	fromBalance = 0,
	sourceId,
}: GrantPostingInput & { fromBalance?: number }): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType: PAYOUT_SOURCE, sourceId });
	if (
		!Number.isInteger(fromBalance) ||
		fromBalance < 0 ||
		fromBalance > amount
	) {
		throw new LedgerGroupInvalidError(
			"Payout balance portion must be an integer between 0 and the payout amount.",
			{ sourceType: PAYOUT_SOURCE, sourceId },
		);
	}
	const legs: LedgerGroup["legs"] = [];
	if (fromBalance > 0) {
		legs.push({
			account: LedgerAccount.CUSTOMER_BALANCE,
			direction: LedgerDirection.DEBIT,
			amount: fromBalance,
		});
	}
	if (amount - fromBalance > 0) {
		legs.push({
			account: LedgerAccount.PAYOUTS_PAYABLE,
			direction: LedgerDirection.DEBIT,
			amount: amount - fromBalance,
		});
	}
	legs.push({
		account: LedgerAccount.MPESA_B2C_UTILITY,
		direction: LedgerDirection.CREDIT,
		amount,
	});
	return {
		sourceType: PAYOUT_SOURCE,
		sourceId,
		description: "M-PESA B2C payout sent to the customer",
		legs,
	};
};

export const payoutFeePosting = ({
	amount,
	sourceId,
}: GrantPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType: PAYOUT_FEE_SOURCE, sourceId });
	return {
		sourceType: PAYOUT_FEE_SOURCE,
		sourceId,
		description: "M-PESA B2C charge for a payout",
		legs: [
			{
				account: LedgerAccount.MPESA_FEES,
				direction: LedgerDirection.DEBIT,
				amount,
			},
			{
				account: LedgerAccount.MPESA_B2C_UTILITY,
				direction: LedgerDirection.CREDIT,
				amount,
			},
		],
	};
};
