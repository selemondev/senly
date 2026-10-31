import type { CanonicalDarajaErrorCode } from "@senly/errors/types";

const GENERIC_FAILURE_MESSAGE = "The payment did not go through.";

const BUYER_FAILURE_MESSAGES: Partial<
	Record<CanonicalDarajaErrorCode, string>
> = {
	transaction_cancelled: "The payment was cancelled on the phone.",
	insufficient_funds: "The M-PESA balance was too low for this payment.",
	invalid_pin: "The M-PESA PIN was wrong.",
	transaction_timeout: "The payment request timed out on the phone.",
	transaction_expired: "The payment request expired before approval.",
	daily_limit_exceeded: "The M-PESA daily limit was reached.",
};

const isMappedCode = (
	code: string,
): code is keyof typeof BUYER_FAILURE_MESSAGES =>
	Object.hasOwn(BUYER_FAILURE_MESSAGES, code);

/** A fixed buyer-facing sentence for a failed payment's canonical result code. */
export const buyerPaymentFailureMessage = (code: string | null): string =>
	(code !== null && isMappedCode(code) && BUYER_FAILURE_MESSAGES[code]) ||
	GENERIC_FAILURE_MESSAGE;
