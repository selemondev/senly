import { LedgerAccount, LedgerDirection } from "@senly/shared";

export type LedgerAccountType = "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";

export interface ChartOfAccountsEntry {
	readonly type: LedgerAccountType;
	readonly normalSide: LedgerDirection;
}

export const CHART_OF_ACCOUNTS = {
	[LedgerAccount.PROVIDER_CLEARING]: {
		type: "ASSET",
		normalSide: LedgerDirection.DEBIT,
	},
	[LedgerAccount.PROVIDER_PAYOUT_FLOAT]: {
		type: "ASSET",
		normalSide: LedgerDirection.DEBIT,
	},
	[LedgerAccount.CUSTOMER_RECEIVABLE]: {
		type: "ASSET",
		normalSide: LedgerDirection.DEBIT,
	},
	[LedgerAccount.PROVIDER_FEES]: {
		type: "EXPENSE",
		normalSide: LedgerDirection.DEBIT,
	},
	[LedgerAccount.VAT_PAYABLE]: {
		type: "LIABILITY",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.CUSTOMER_BALANCE]: {
		type: "LIABILITY",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.CREDITS_LIABILITY]: {
		type: "LIABILITY",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.PAYOUTS_PAYABLE]: {
		type: "LIABILITY",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.DEFERRED_REVENUE]: {
		type: "LIABILITY",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.REFUNDS_PAYABLE]: {
		type: "LIABILITY",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.REVENUE]: {
		type: "REVENUE",
		normalSide: LedgerDirection.CREDIT,
	},
	[LedgerAccount.ROUNDING_DIFFERENCES]: {
		type: "REVENUE",
		normalSide: LedgerDirection.CREDIT,
	},
} as const satisfies Record<LedgerAccount, ChartOfAccountsEntry>;

export const isChartAccount = (account: string): account is LedgerAccount =>
	Object.hasOwn(CHART_OF_ACCOUNTS, account);
