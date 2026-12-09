import { TestClocksDisabledError } from "@senly/errors";

import { addBillingPeriods } from "@/core/subscriptions/billing-period";
import type { PaymentContext } from "@/core/types/context";

export type TestClockAdvanceLimit = "two_billing_periods" | "two_years";

export interface AllowedAdvanceLimit {
	at: Date;
	limit: TestClockAdvanceLimit;
}

export const latestAllowedAdvance = (input: {
	frozenTime: Date;
	shortestInterval: {
		interval: "day" | "week" | "month" | "year";
		count: number;
	} | null;
	zone: string;
}): AllowedAdvanceLimit => {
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

export const TEST_CLOCK_CUSTOMER_LIMIT = 100;

export const assertTestClocksEnabled = (
	context: Pick<PaymentContext, "options">,
) => {
	if (!context.options.testClocks) throw new TestClocksDisabledError();
};
