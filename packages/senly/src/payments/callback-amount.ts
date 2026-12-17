import { quantizeToAmountStep } from "./money-scale";

export const isCallbackAmountAcceptable = (
	expectedAmount: number,
	reportedAmount: number | undefined,
	step = 100,
): boolean =>
	reportedAmount !== undefined &&
	reportedAmount === quantizeToAmountStep(expectedAmount, step);
