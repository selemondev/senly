import { addBillingPeriods } from "@/core/subscriptions/billing-period";

export type TestClockAdvanceLimit = "two_billing_periods" | "two_years";

/** The furthest one advance may move a clock: two periods of its shortest subscription interval, else two years. */
export const latestAllowedAdvance = (input: {
	frozenTime: Date;
	shortestInterval: {
		interval: "day" | "week" | "month" | "year";
		count: number;
	} | null;
}): { at: Date; limit: TestClockAdvanceLimit } => {
	if (!input.shortestInterval) {
		return {
			at: addBillingPeriods(input.frozenTime, "YEAR", 1, 2),
			limit: "two_years",
		};
	}
	// Same UTC month clamping as renewals, so Jan 31 + 2 months lands on Mar 31 like the second renewal.
	return {
		at: addBillingPeriods(
			input.frozenTime,
			input.shortestInterval.interval.toUpperCase(),
			input.shortestInterval.count,
			2,
		),
		limit: "two_billing_periods",
	};
};
