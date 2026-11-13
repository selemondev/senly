import { KES_MINOR_UNITS_PER_SHILLING, quantizeToUnit } from "./money-scale";

export const isCallbackAmountAcceptable = (
	expectedAmount: number,
	reportedAmount: number | undefined,
	unit: number = KES_MINOR_UNITS_PER_SHILLING,
): boolean =>
	reportedAmount !== undefined &&
	reportedAmount === quantizeToUnit(expectedAmount, unit);
