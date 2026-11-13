import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { LedgerGroupInvalidError } from "./ledger-error";
import type { LedgerGroup } from "./ledger-writer";

interface CapturedPostingInput {
	amount: number;
	tax?: number;
	settlementExcess?: number;
	sourceId: string;
	transactionId?: string;
	clearingAccount?: string;
}

interface RefundPostingInput extends CapturedPostingInput {
	fromBalance?: number;
}

interface BalanceFundedPostingInput {
	amount: number;
	settlementExcess?: number;
	sourceId: string;
	transactionId?: string;
	clearingAccount?: string;
}

interface RefundReclaimedPostingInput extends GrantPostingInput {
	clearingAccount?: string;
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
	sourceId,
	transactionId,
	clearingAccount = LedgerAccount.MPESA_CLEARING,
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
			account: clearingAccount,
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
	sourceId,
	transactionId,
	clearingAccount = LedgerAccount.MPESA_CLEARING,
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
	assertTaxWithinGross(amount - fromBalance, tax, context);
	assertSettlementExcess(settlementExcess, context);
	const net = amount - fromBalance - tax;
	const legs: LedgerGroup["legs"] = [];
	if (fromBalance > 0) {
		legs.push({
			account: LedgerAccount.CUSTOMER_BALANCE,
			direction: LedgerDirection.DEBIT,
			amount: fromBalance,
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
		account: clearingAccount,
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
	clearingAccount = LedgerAccount.MPESA_CLEARING,
}: BalanceFundedPostingInput): LedgerGroup => {
	const context = { sourceType: "payment_intent", sourceId };
	assertPositiveAmount(amount, context);
	assertSettlementExcess(settlementExcess, context);
	const legs: LedgerGroup["legs"] = [
		{
			account: clearingAccount,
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
): LedgerGroup["legs"] => {
	const legs: LedgerGroup["legs"] = [];
	if (amount - tax > 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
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
	clearingAccount = LedgerAccount.MPESA_CLEARING,
}: RefundReclaimedPostingInput): LedgerGroup => {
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
				account: clearingAccount,
				direction: LedgerDirection.CREDIT,
				amount,
			},
		],
	};
};
