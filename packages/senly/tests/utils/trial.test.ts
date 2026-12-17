import { describe, expect, it } from "vitest";

import { subscriptionTrialDays } from "@/core/utils/trial";

describe("subscriptionTrialDays", () => {
	it.each([
		{
			name: "no trial on any price",
			session: null,
			prices: [{ trial_period_days: null }, { trial_period_days: null }],
			days: 0,
		},
		{
			name: "a trial on the first price",
			session: null,
			prices: [{ trial_period_days: 14 }, { trial_period_days: null }],
			days: 14,
		},
		{
			name: "a trial on the second price",
			session: undefined,
			prices: [{ trial_period_days: null }, { trial_period_days: 14 }],
			days: 14,
		},
		{
			name: "trials on both prices",
			session: null,
			prices: [{ trial_period_days: 7 }, { trial_period_days: 30 }],
			days: 30,
		},
		{
			name: "session trial days over the price trials",
			session: 3,
			prices: [{ trial_period_days: 7 }, { trial_period_days: 30 }],
			days: 3,
		},
		{
			name: "session trial days of 0 over a price trial",
			session: 0,
			prices: [{ trial_period_days: 14 }],
			days: 0,
		},
		{
			name: "no prices",
			session: null,
			prices: [],
			days: 0,
		},
	])("gives $days days for $name", ({ session, prices, days }) => {
		expect(subscriptionTrialDays(session, prices)).toBe(days);
	});
});
