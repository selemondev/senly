import { LedgerAccount } from "@senly/shared";

// SAFETY: LedgerAccount is a non-empty string enum.
export const PUBLISHED_LEDGER_ACCOUNTS = Object.values(LedgerAccount) as [
	LedgerAccount,
	...LedgerAccount[],
];

export type PublishedLedgerAccount = LedgerAccount;

export const publishedLedgerAccount = (
	account: `${LedgerAccount}`,
): PublishedLedgerAccount => {
	// SAFETY: template literal `${LedgerAccount}` spans the exact member set of LedgerAccount.
	return account as LedgerAccount;
};

export const ledgerAccountFromPublished = (
	published: PublishedLedgerAccount,
): LedgerAccount => published;
