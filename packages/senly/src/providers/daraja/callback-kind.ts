export const DarajaCallbackKind = {
	STK: "stk",
	TRANSACTION_STATUS: "transaction_status",
	TRANSACTION_STATUS_TIMEOUT: "transaction_status_timeout",
	REVERSAL: "reversal",
	B2C_RESULT: "b2c_result",
	ACCOUNT_BALANCE_RESULT: "account_balance_result",
	C2B_VALIDATION: "c2b_validation",
	C2B_CONFIRMATION: "c2b_confirmation",
	PULL: "pull",
	UNKNOWN: "unknown",
} as const;

export type DarajaCallbackKind =
	(typeof DarajaCallbackKind)[keyof typeof DarajaCallbackKind];
