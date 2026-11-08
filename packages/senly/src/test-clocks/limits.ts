import { addBillingPeriods } from "@/core/subscriptions/billing-period";

export type TestClockAdvanceLimit = "two_billing_periods" | "two_years";

export const latestAllowedAdvance = (input: {
	frozenTime: Date;
	shortestInterval: {
		interval: "day" | "week" | "month" | "year";
		count: number;
	} | null;
	zone: string;
}): { at: Date; limit: TestClockAdvanceLimit } => {
	if (!input.shortestInterval) {
		return {
			at: addBillingPeriods(input.frozenTime, "YEAR", 1, input.zone, 2),
			limit: "two_years",
		};
	}
	return {
		at: addBillingPeriods(
			input.frozenTime,
			input.shortestInterval.interval.toUpperCase(),
			input.shortestInterval.count,
			input.zone,
			2,
		),
		limit: "two_billing_periods",
	};
};
