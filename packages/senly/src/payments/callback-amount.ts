import { quantizeToShillingMinorUnits } from "./money-scale";

export const isCallbackAmountAcceptable = (
	expectedAmount: number,
	reportedAmount: number | undefined,
): boolean =>
	reportedAmount !== undefined &&
	reportedAmount === quantizeToShillingMinorUnits(expectedAmount);
