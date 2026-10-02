import { quantizeToShillingMinorUnits } from "./money-scale";

// M-Pesa callbacks are IP-allowlisted but not signed, so a success settles only when its whole-shilling
// amount matches; a missing amount is rejected because a genuine STK success always carries one.
export const isCallbackAmountAcceptable = (
	expectedAmount: number,
	reportedAmount: number | undefined,
): boolean =>
	reportedAmount !== undefined &&
	reportedAmount === quantizeToShillingMinorUnits(expectedAmount);
