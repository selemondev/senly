import {
	TestClockCustomerLimitError,
	TestClockNotFoundError,
	TestClocksDisabledError,
} from "@senly/errors";

import { addBillingPeriods } from "@/core/subscriptions/billing-period";
import type { PaymentContext } from "@/core/types/context";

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

const TEST_CLOCK_CUSTOMER_LIMIT = 100;

// The count runs outside the insert's transaction, so two racing creates can land one customer over.
export const assertTestClockAcceptsCustomer = async (
	context: Pick<PaymentContext, "options" | "internalAdapter">,
	testClockId: string,
) => {
	if (!context.options.testClocks) throw new TestClocksDisabledError();
	const clock = await context.internalAdapter.findTestClockById(testClockId);
	if (!clock) throw new TestClockNotFoundError(testClockId);
	const customers =
		await context.internalAdapter.countTestClockCustomers(testClockId);
	if (customers >= TEST_CLOCK_CUSTOMER_LIMIT) {
		throw new TestClockCustomerLimitError(testClockId);
	}
};
