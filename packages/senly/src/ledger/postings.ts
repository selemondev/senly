import type { Currency } from "@senly/shared";
import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { exactInteger } from "@/core/utils/exact-integer";

import { LedgerGroupInvalidError } from "./ledger-error";
import type { LedgerGroup } from "./ledger-writer";
import {
	type VatCollectionInvoice,
	vatCollectionAccount,
} from "./tax-allocation";

export interface LedgerNetwork {
	provider: string;
	name: string;
}

interface CapturedPostingInput {
	amount: number;
	currency: Currency;
	network: LedgerNetwork;
	tax?: number;
	settlementExcess?: number;
	applied?: number;
	vatInvoice?: VatCollectionInvoice | null;
	sourceId: string;
	transactionId?: string;
	effectiveAt?: Date | null;
	undelivered?: boolean;
}

interface RefundPostingInput {
	amount: number;
	currency: Currency;
	provider: string;
	tax?: number;
	settlementExcess?: number;
	fromBalance?: number;
	fromUnapplied?: number;
	vatInvoice?: VatCollectionInvoice | null;
	sourceId: string;
	transactionId?: string;
	heldAsLiability?: boolean;
}

interface X402KeptPostingInput {
	amount: number;
	currency: Currency;
	sourceId: string;
	transactionId?: string;
}

interface BalanceFundedPostingInput {
	amount: number;
	currency: Currency;
	network: LedgerNetwork;
	settlementExcess?: number;
	sourceId: string;
	transactionId?: string;
	effectiveAt?: Date | null;
}

interface GrantPostingInput {
	amount: number;
	currency: Currency;
	sourceId: string;
}

interface NetworkPostingInput extends GrantPostingInput {
	network: LedgerNetwork;
}

interface TaxedBalancePostingInput {
	amount: number;
	currency: Currency;
	tax: number;
	vatInvoice?: VatCollectionInvoice | null;
	sourceId: string;
}

const CUSTOMER_BALANCE_SOURCE = "customer_balance_transaction";
const INVOICE_SOURCE = "invoice";
const INVOICE_VOID_SOURCE = "invoice_void";
const REVENUE_RECOGNITION_SOURCE = "revenue_recognition";
const CREDIT_NOTE_SOURCE = "credit_note";
const VAT_BAD_DEBT_RELIEF_SOURCE = "vat_bad_debt_relief";
const X402_KEPT_SOURCE = "x402_payment";

const assertTaxWithinGross = (
	amount: number,
	tax: number,
	context: { sourceType: string; sourceId: string },
): void => {
	if (!Number.isSafeInteger(amount) || amount < 0) {
		throw new LedgerGroupInvalidError(
			"Posting gross amount must be a non-negative integer (minor units).",
			context,
		);
	}
	if (!Number.isSafeInteger(tax) || tax < 0 || tax > amount) {
		throw new LedgerGroupInvalidError(
			"Posting tax must be a non-negative integer not exceeding the gross amount.",
			context,
		);
	}
};

const assertSettlementExcess = (
	amount: number,
	settlementExcess: number,
	context: { sourceType: string; sourceId: string },
): void => {
	if (
		!Number.isSafeInteger(settlementExcess) ||
		settlementExcess < 0 ||
		!Number.isSafeInteger(amount + settlementExcess)
	) {
		throw new LedgerGroupInvalidError(
			"Settlement excess must be non-negative and the gross settlement must fit in safe integer minor units.",
			context,
		);
	}
};

const pushOrMergeLeg = (
	legs: LedgerGroup["legs"],
	leg: Extract<LedgerGroup["legs"][number], { provider?: never }>,
): void => {
	const existing = legs.find(
		(entry) =>
			entry.account === leg.account &&
			entry.direction === leg.direction &&
			entry.currency === leg.currency &&
			entry.provider === undefined,
	);
	if (existing) {
		existing.amount = exactInteger(existing.amount + leg.amount);
		return;
	}
	legs.push(leg);
};

export const paymentCapturedPosting = ({
	amount,
	currency,
	network,
	tax = 0,
	settlementExcess = 0,
	applied,
	vatInvoice,
	sourceId,
	transactionId,
	effectiveAt,
	undelivered = false,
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
	assertSettlementExcess(amount, settlementExcess, context);
	const net = appliedAmount - tax;
	const unapplied = amount - appliedAmount;
	const grossReceived = amount + settlementExcess;
	const legs: LedgerGroup["legs"] = [
		{
			account: LedgerAccount.PROVIDER_CLEARING,
			direction: LedgerDirection.DEBIT,
			amount: grossReceived,
			currency,
			provider: network.provider,
		},
	];
	if (net > 0) {
		pushOrMergeLeg(legs, {
			account: undelivered
				? LedgerAccount.CREDITS_LIABILITY
				: applied === undefined
					? LedgerAccount.REVENUE
					: LedgerAccount.CUSTOMER_RECEIVABLE,
			direction: LedgerDirection.CREDIT,
			amount: net,
			currency,
		});
	}
	if (unapplied > 0) {
		legs.push({
			account: LedgerAccount.REFUNDS_PAYABLE,
			direction: LedgerDirection.CREDIT,
			amount: unapplied,
			currency,
		});
	}
	if (tax > 0) {
		pushOrMergeLeg(legs, {
			account: vatCollectionAccount(vatInvoice),
			direction: LedgerDirection.CREDIT,
			amount: tax,
			currency,
		});
	}
	if (settlementExcess > 0) {
		legs.push({
			account: LedgerAccount.CREDITS_LIABILITY,
			direction: LedgerDirection.CREDIT,
			amount: settlementExcess,
			currency,
		});
	}
	const group: LedgerGroup = {
		sourceType: "payment_intent",
		sourceId,
		transactionId,
		description: `${network.name} payment captured`,
		legs,
	};
	if (effectiveAt !== undefined) group.effectiveAt = effectiveAt;
	return group;
};

export const x402KeptPosting = ({
	amount,
	currency,
	sourceId,
	transactionId,
}: X402KeptPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType: X402_KEPT_SOURCE, sourceId });
	return {
		sourceType: X402_KEPT_SOURCE,
		sourceId,
		transactionId,
		description: "Undelivered x402 payment kept",
		legs: [
			{
				account: LedgerAccount.CREDITS_LIABILITY,
				direction: LedgerDirection.DEBIT,
				amount,
				currency,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
			},
		],
	};
};

const assertPositiveAmount = (
	amount: number,
	context: { sourceType: string; sourceId: string },
): void => {
	if (!Number.isSafeInteger(amount) || amount <= 0) {
		throw new LedgerGroupInvalidError(
			"Posting amount must be a positive integer (minor units).",
			context,
		);
	}
};

export const refundSettledPosting = ({
	amount,
	currency,
	provider,
	tax = 0,
	settlementExcess = 0,
	fromBalance = 0,
	fromUnapplied = 0,
	vatInvoice,
	sourceId,
	transactionId,
	heldAsLiability = false,
}: RefundPostingInput): LedgerGroup => {
	const context = { sourceType: "refund", sourceId };
	if (
		!Number.isSafeInteger(fromBalance) ||
		fromBalance < 0 ||
		fromBalance > amount
	) {
		throw new LedgerGroupInvalidError(
			"Refund balance portion must be an integer between 0 and the refund amount.",
			context,
		);
	}
	if (
		!Number.isSafeInteger(fromUnapplied) ||
		fromUnapplied < 0 ||
		fromUnapplied > amount - fromBalance
	) {
		throw new LedgerGroupInvalidError(
			"Refund unapplied portion must be an integer between 0 and the refund amount left after the balance portion.",
			context,
		);
	}
	assertTaxWithinGross(amount - fromBalance - fromUnapplied, tax, context);
	assertSettlementExcess(amount, settlementExcess, context);
	const net = amount - fromBalance - fromUnapplied - tax;
	const legs: LedgerGroup["legs"] = [];
	if (fromBalance > 0) {
		legs.push({
			account: LedgerAccount.CUSTOMER_BALANCE,
			direction: LedgerDirection.DEBIT,
			amount: fromBalance,
			currency,
		});
	}
	if (fromUnapplied > 0) {
		legs.push({
			account: LedgerAccount.REFUNDS_PAYABLE,
			direction: LedgerDirection.DEBIT,
			amount: fromUnapplied,
			currency,
		});
	}
	if (net > 0) {
		legs.push({
			account: heldAsLiability
				? LedgerAccount.CREDITS_LIABILITY
				: LedgerAccount.REVENUE,
			direction: LedgerDirection.DEBIT,
			amount: net,
			currency,
		});
	}
	if (tax > 0) {
		legs.push({
			account: vatCollectionAccount(vatInvoice),
			direction: LedgerDirection.DEBIT,
			amount: tax,
			currency,
		});
	}
	if (settlementExcess > 0) {
		legs.push({
			account: LedgerAccount.CREDITS_LIABILITY,
			direction: LedgerDirection.DEBIT,
			amount: settlementExcess,
			currency,
		});
	}
	legs.push({
		account: LedgerAccount.PROVIDER_CLEARING,
		direction: LedgerDirection.CREDIT,
		amount: amount + settlementExcess,
		currency,
		provider,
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
	currency,
	network,
	settlementExcess = 0,
	sourceId,
	transactionId,
	effectiveAt,
}: BalanceFundedPostingInput): LedgerGroup => {
	const context = { sourceType: "payment_intent", sourceId };
	assertPositiveAmount(amount, context);
	assertSettlementExcess(amount, settlementExcess, context);
	const legs: LedgerGroup["legs"] = [
		{
			account: LedgerAccount.PROVIDER_CLEARING,
			direction: LedgerDirection.DEBIT,
			amount: amount + settlementExcess,
			currency,
			provider: network.provider,
		},
		{
			account: LedgerAccount.CUSTOMER_BALANCE,
			direction: LedgerDirection.CREDIT,
			amount,
			currency,
		},
	];
	if (settlementExcess > 0) {
		legs.push({
			account: LedgerAccount.CREDITS_LIABILITY,
			direction: LedgerDirection.CREDIT,
			amount: settlementExcess,
			currency,
		});
	}
	const group: LedgerGroup = {
		sourceType: "payment_intent",
		sourceId,
		transactionId,
		description: `${network.name} payment credited to customer balance`,
		legs,
	};
	if (effectiveAt !== undefined) group.effectiveAt = effectiveAt;
	return group;
};

const revenueAndTaxLegs = (
	amount: number,
	tax: number,
	currency: Currency,
	direction: LedgerDirection,
	netAccount: LedgerAccount.REVENUE | LedgerAccount.CUSTOMER_RECEIVABLE,
	vatInvoice?: VatCollectionInvoice | null,
): LedgerGroup["legs"] => {
	const legs: LedgerGroup["legs"] = [];
	if (amount - tax > 0) {
		pushOrMergeLeg(legs, {
			account: netAccount,
			direction,
			amount: amount - tax,
			currency,
		});
	}
	if (tax > 0) {
		pushOrMergeLeg(legs, {
			account: vatCollectionAccount(vatInvoice),
			direction,
			amount: tax,
			currency,
		});
	}
	return legs;
};

const taxedBalancePosting = (
	{ amount, currency, tax, vatInvoice, sourceId }: TaxedBalancePostingInput,
	balanceDirection: LedgerDirection,
	description: string,
	netAccount:
		| LedgerAccount.REVENUE
		| LedgerAccount.CUSTOMER_RECEIVABLE = LedgerAccount.REVENUE,
): LedgerGroup => {
	const context = { sourceType: CUSTOMER_BALANCE_SOURCE, sourceId };
	assertPositiveAmount(amount, context);
	assertTaxWithinGross(amount, tax, context);
	const balanceLeg: LedgerGroup["legs"][number] = {
		account: LedgerAccount.CUSTOMER_BALANCE,
		direction: balanceDirection,
		amount,
		currency,
	};
	const otherLegs = revenueAndTaxLegs(
		amount,
		tax,
		currency,
		balanceDirection === LedgerDirection.CREDIT
			? LedgerDirection.DEBIT
			: LedgerDirection.CREDIT,
		netAccount,
		vatInvoice,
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
	currency,
	tax,
	sourceId,
}: Omit<TaxedBalancePostingInput, "vatInvoice">): LedgerGroup => {
	const context = { sourceType: CUSTOMER_BALANCE_SOURCE, sourceId };
	assertPositiveAmount(amount, context);
	if (!Number.isSafeInteger(tax)) {
		throw new LedgerGroupInvalidError(
			"Proration VAT must be an integer (minor units).",
			context,
		);
	}
	const legs: LedgerGroup["legs"] = [];
	for (const [account, signed] of [
		[LedgerAccount.REVENUE, exactInteger(amount - tax)],
		[LedgerAccount.VAT_PAYABLE, tax],
	] as const) {
		if (signed !== 0) {
			legs.push({
				account,
				direction: signed > 0 ? LedgerDirection.DEBIT : LedgerDirection.CREDIT,
				amount: Math.abs(signed),
				currency,
			});
		}
	}
	legs.push({
		account: LedgerAccount.CUSTOMER_BALANCE,
		direction: LedgerDirection.CREDIT,
		amount,
		currency,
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
	input: Omit<TaxedBalancePostingInput, "vatInvoice">,
): LedgerGroup =>
	taxedBalancePosting(
		{ ...input, vatInvoice: null },
		LedgerDirection.CREDIT,
		"Credit note credited to customer balance",
	);

export const creditNoteVoidedPosting = (
	input: Omit<TaxedBalancePostingInput, "vatInvoice">,
): LedgerGroup =>
	taxedBalancePosting(
		{ ...input, vatInvoice: null },
		LedgerDirection.DEBIT,
		"Voided credit note taken back from customer balance",
	);

export const creditsGrantedPosting = ({
	amount,
	currency,
	tax = 0,
	sourceId,
}: GrantPostingInput & { tax?: number }): LedgerGroup =>
	taxedBalancePosting(
		{ amount, currency, tax, sourceId },
		LedgerDirection.CREDIT,
		"Customer balance granted",
	);

export const providerCreditedToBalancePosting = ({
	amount,
	currency,
	network,
	sourceId,
}: NetworkPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
	});
	return {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
		description: `${network.name} prompt payment credited to customer balance`,
		legs: [
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.DEBIT,
				amount,
				currency,
				provider: network.provider,
			},
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
			},
		],
	};
};

export const creditsDebitedPosting = ({
	amount,
	currency,
	tax = 0,
	sourceId,
}: GrantPostingInput & { tax?: number }): LedgerGroup =>
	taxedBalancePosting(
		{ amount, currency, tax, sourceId },
		LedgerDirection.DEBIT,
		"Customer balance debited",
	);

export const refundReclaimedPosting = ({
	amount,
	currency,
	network,
	sourceId,
}: NetworkPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
	});
	return {
		sourceType: CUSTOMER_BALANCE_SOURCE,
		sourceId,
		description: `Returned refund balance reclaimed after ${network.name} paid the refund`,
		legs: [
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.DEBIT,
				amount,
				currency,
			},
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
				provider: network.provider,
			},
		],
	};
};

interface InvoiceFinalizedPostingInput {
	receivable: number;
	revenue: number;
	deferred: number;
	rounding: number;
	tax?: number;
	currency: Currency;
	sourceId: string;
}

interface InvoiceAmountPostingInput {
	amount: number;
	currency: Currency;
	sourceId: string;
}

interface TaxedInvoiceAmountPostingInput extends InvoiceAmountPostingInput {
	tax?: number;
}

export const invoiceFinalizedPosting = ({
	receivable,
	revenue,
	deferred,
	rounding,
	tax = 0,
	currency,
	sourceId,
}: InvoiceFinalizedPostingInput): LedgerGroup => {
	const context = { sourceType: INVOICE_SOURCE, sourceId };
	assertPositiveAmount(receivable, context);
	if (
		!Number.isSafeInteger(revenue) ||
		!Number.isSafeInteger(deferred) ||
		!Number.isSafeInteger(rounding) ||
		!Number.isSafeInteger(tax) ||
		revenue < 0 ||
		deferred < 0 ||
		tax < 0 ||
		BigInt(revenue) + BigInt(deferred) + BigInt(rounding) + BigInt(tax) !==
			BigInt(receivable)
	) {
		throw new LedgerGroupInvalidError(
			"Invoice revenue, deferred revenue, and tax must be non-negative integers that add up to the receivable less the rounding.",
			context,
		);
	}
	const legs: LedgerGroup["legs"] = [
		{
			account: LedgerAccount.CUSTOMER_RECEIVABLE,
			direction: LedgerDirection.DEBIT,
			amount: receivable,
			currency,
		},
	];
	if (revenue > 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
			direction: LedgerDirection.CREDIT,
			amount: revenue,
			currency,
		});
	}
	if (deferred > 0) {
		legs.push({
			account: LedgerAccount.DEFERRED_REVENUE,
			direction: LedgerDirection.CREDIT,
			amount: deferred,
			currency,
		});
	}
	if (rounding !== 0) {
		legs.push({
			account: LedgerAccount.ROUNDING_DIFFERENCES,
			direction: rounding > 0 ? LedgerDirection.CREDIT : LedgerDirection.DEBIT,
			amount: Math.abs(rounding),
			currency,
		});
	}
	if (tax > 0) {
		legs.push({
			account: LedgerAccount.VAT_PAYABLE,
			direction: LedgerDirection.CREDIT,
			amount: tax,
			currency,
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
	currency,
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
				currency,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
			},
		],
	};
};

const receivableAgainstRevenuePosting = (
	{ amount, tax = 0, currency, sourceId }: TaxedInvoiceAmountPostingInput,
	sourceType: string,
	description: string,
	receivableDirection: LedgerDirection,
): LedgerGroup => {
	const context = { sourceType, sourceId };
	assertPositiveAmount(amount, context);
	assertTaxWithinGross(amount, tax, context);
	const counterDirection =
		receivableDirection === LedgerDirection.CREDIT
			? LedgerDirection.DEBIT
			: LedgerDirection.CREDIT;
	const net = amount - tax;
	const legs: LedgerGroup["legs"] = [];
	if (net > 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
			direction: counterDirection,
			amount: net,
			currency,
		});
	}
	if (tax > 0) {
		legs.push({
			account: LedgerAccount.VAT_PAYABLE,
			direction: counterDirection,
			amount: tax,
			currency,
		});
	}
	legs.push({
		account: LedgerAccount.CUSTOMER_RECEIVABLE,
		direction: receivableDirection,
		amount,
		currency,
	});
	return {
		sourceType,
		sourceId,
		description,
		legs,
	};
};

export const invoiceVoidedPosting = ({
	amount,
	rounding,
	tax = 0,
	currency,
	sourceId,
}: InvoiceAmountPostingInput & {
	rounding: number;
	tax?: number;
}): LedgerGroup => {
	const context = { sourceType: INVOICE_VOID_SOURCE, sourceId };
	if (!Number.isSafeInteger(amount) || amount < 0) {
		throw new LedgerGroupInvalidError(
			"Voided invoice receivable amount must be a non-negative integer (minor units).",
			context,
		);
	}
	if (!Number.isSafeInteger(tax) || tax < 0) {
		throw new LedgerGroupInvalidError(
			"Voided invoice tax must be a non-negative integer (minor units).",
			context,
		);
	}
	if (amount === 0 && tax === 0) {
		throw new LedgerGroupInvalidError(
			"Voided invoice posting requires a positive receivable or tax amount.",
			context,
		);
	}
	if (!Number.isSafeInteger(rounding)) {
		throw new LedgerGroupInvalidError(
			"A voided invoice's rounding must be an integer (minor units).",
			context,
		);
	}
	const revenue = exactInteger(BigInt(amount) - BigInt(rounding) - BigInt(tax));
	const legs: LedgerGroup["legs"] = [];
	if (revenue !== 0) {
		legs.push({
			account: LedgerAccount.REVENUE,
			direction: revenue > 0 ? LedgerDirection.DEBIT : LedgerDirection.CREDIT,
			amount: Math.abs(revenue),
			currency,
		});
	}
	if (tax > 0) {
		legs.push({
			account: LedgerAccount.VAT_PAYABLE,
			direction: LedgerDirection.DEBIT,
			amount: tax,
			currency,
		});
	}
	if (rounding !== 0) {
		legs.push({
			account: LedgerAccount.ROUNDING_DIFFERENCES,
			direction: rounding > 0 ? LedgerDirection.DEBIT : LedgerDirection.CREDIT,
			amount: Math.abs(rounding),
			currency,
		});
	}
	if (amount > 0) {
		legs.push({
			account: LedgerAccount.CUSTOMER_RECEIVABLE,
			direction: LedgerDirection.CREDIT,
			amount,
			currency,
		});
	}
	return {
		sourceType: INVOICE_VOID_SOURCE,
		sourceId,
		description: "Unpaid invoice amount reversed on void",
		legs,
	};
};

export const creditNoteReducedPosting = (
	input: TaxedInvoiceAmountPostingInput,
): LedgerGroup =>
	receivableAgainstRevenuePosting(
		input,
		CREDIT_NOTE_SOURCE,
		"Credit note reduced the amount due",
		LedgerDirection.CREDIT,
	);

export const creditNoteReductionVoidedPosting = (
	input: TaxedInvoiceAmountPostingInput,
): LedgerGroup =>
	receivableAgainstRevenuePosting(
		input,
		CREDIT_NOTE_SOURCE,
		"Voided credit note restored the amount due",
		LedgerDirection.DEBIT,
	);

export const creditNoteVatAdjustmentPosting = ({
	amount,
	currency,
	sourceId,
}: InvoiceAmountPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType: CREDIT_NOTE_SOURCE, sourceId });
	return {
		sourceType: CREDIT_NOTE_SOURCE,
		sourceId,
		description: "Credit note reversed accrual VAT payable",
		legs: [
			{
				account: LedgerAccount.VAT_PAYABLE,
				direction: LedgerDirection.DEBIT,
				amount,
				currency,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
			},
		],
	};
};

export const vatBadDebtReliefPosting = ({
	amount,
	currency,
	sourceId,
}: InvoiceAmountPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, {
		sourceType: VAT_BAD_DEBT_RELIEF_SOURCE,
		sourceId,
	});
	return {
		sourceType: VAT_BAD_DEBT_RELIEF_SOURCE,
		sourceId,
		description: "Accrual VAT bad-debt relief recorded",
		legs: [
			{
				account: LedgerAccount.VAT_PAYABLE,
				direction: LedgerDirection.DEBIT,
				amount,
				currency,
			},
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
			},
		],
	};
};

export const PAYOUT_SOURCE = "payout";

export const PAYOUT_FEE_SOURCE = "payout_fee";

export const payoutSettledPosting = ({
	amount,
	currency,
	network,
	fromBalance = 0,
	sourceId,
}: NetworkPostingInput & { fromBalance?: number }): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType: PAYOUT_SOURCE, sourceId });
	if (
		!Number.isSafeInteger(fromBalance) ||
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
			currency,
		});
	}
	if (amount - fromBalance > 0) {
		legs.push({
			account: LedgerAccount.PAYOUTS_PAYABLE,
			direction: LedgerDirection.DEBIT,
			amount: amount - fromBalance,
			currency,
		});
	}
	legs.push({
		account: LedgerAccount.PROVIDER_PAYOUT_FLOAT,
		direction: LedgerDirection.CREDIT,
		amount,
		currency,
		provider: network.provider,
	});
	return {
		sourceType: PAYOUT_SOURCE,
		sourceId,
		description: `${network.name} payout sent to the customer`,
		legs,
	};
};

export const payoutFeePosting = ({
	amount,
	currency,
	network,
	sourceId,
}: NetworkPostingInput): LedgerGroup => {
	assertPositiveAmount(amount, { sourceType: PAYOUT_FEE_SOURCE, sourceId });
	return {
		sourceType: PAYOUT_FEE_SOURCE,
		sourceId,
		description: `${network.name} charge for a payout`,
		legs: [
			{
				account: LedgerAccount.PROVIDER_FEES,
				direction: LedgerDirection.DEBIT,
				amount,
				currency,
				provider: network.provider,
			},
			{
				account: LedgerAccount.PROVIDER_PAYOUT_FLOAT,
				direction: LedgerDirection.CREDIT,
				amount,
				currency,
				provider: network.provider,
			},
		],
	};
};
