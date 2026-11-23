const PUBLISHED_ERROR_CODES = new Map([
	["PAYMENT_PROMPT_FAILED", "STK_PUSH_FAILED"],
	["REFUND_PROVIDER_BALANCE_INSUFFICIENT", "REFUND_MPESA_BALANCE_INSUFFICIENT"],
]);

export const publishedErrorCode = (code: string): string =>
	PUBLISHED_ERROR_CODES.get(code) ?? code;
