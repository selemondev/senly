import { quantizeToShillingMinorUnits } from "./money-scale";

/**
 * M-Pesa callbacks are only IP-allowlisted, not signed, so a "success" settles only
 * when its amount matches the request at whole-shilling granularity (the
 * shilling-quantized expectation). A missing amount is rejected: a genuine STK
 * success always carries one, and accepting it would let a forged amount-less
 * callback settle in full.
 */
export const isCallbackAmountAcceptable = (
	expectedAmount: number,
	reportedAmount: number | undefined,
): boolean =>
	reportedAmount !== undefined &&
	reportedAmount === quantizeToShillingMinorUnits(expectedAmount);
