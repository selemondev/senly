import { LedgerAccount } from "@senly/shared";

export const PUBLISHED_LEDGER_ACCOUNTS = [
	"MPESA_CLEARING",
	"CUSTOMER_RECEIVABLE",
	"REVENUE",
	"DEFERRED_REVENUE",
	"REFUNDS_PAYABLE",
	"CREDITS_LIABILITY",
	"VAT_PAYABLE",
	"CUSTOMER_BALANCE",
	"MPESA_B2C_UTILITY",
	"PAYOUTS_PAYABLE",
	"MPESA_FEES",
	"ROUNDING_DIFFERENCES",
] as const;

export type PublishedLedgerAccount = (typeof PUBLISHED_LEDGER_ACCOUNTS)[number];

const PUBLISHED_NAMES: Record<`${LedgerAccount}`, PublishedLedgerAccount> = {
	[LedgerAccount.PROVIDER_CLEARING]: "MPESA_CLEARING",
	[LedgerAccount.CUSTOMER_RECEIVABLE]: "CUSTOMER_RECEIVABLE",
	[LedgerAccount.REVENUE]: "REVENUE",
	[LedgerAccount.DEFERRED_REVENUE]: "DEFERRED_REVENUE",
	[LedgerAccount.REFUNDS_PAYABLE]: "REFUNDS_PAYABLE",
	[LedgerAccount.CREDITS_LIABILITY]: "CREDITS_LIABILITY",
	[LedgerAccount.VAT_PAYABLE]: "VAT_PAYABLE",
	[LedgerAccount.CUSTOMER_BALANCE]: "CUSTOMER_BALANCE",
	[LedgerAccount.PROVIDER_PAYOUT_FLOAT]: "MPESA_B2C_UTILITY",
	[LedgerAccount.PAYOUTS_PAYABLE]: "PAYOUTS_PAYABLE",
	[LedgerAccount.PROVIDER_FEES]: "MPESA_FEES",
	[LedgerAccount.ROUNDING_DIFFERENCES]: "ROUNDING_DIFFERENCES",
};

const ACCOUNTS_BY_PUBLISHED_NAME = new Map(
	Object.entries(PUBLISHED_NAMES).map(([account, published]) => [
		published,
		// SAFETY: the keys of PUBLISHED_NAMES are exactly the LedgerAccount values.
		account as LedgerAccount,
	]),
);

export const publishedLedgerAccount = (
	account: `${LedgerAccount}`,
): PublishedLedgerAccount => PUBLISHED_NAMES[account];

export const ledgerAccountFromPublished = (
	published: PublishedLedgerAccount,
): LedgerAccount => {
	const account = ACCOUNTS_BY_PUBLISHED_NAME.get(published);
	if (account === undefined) {
		throw new Error(`No ledger account is published as ${published}.`);
	}
	return account;
};
