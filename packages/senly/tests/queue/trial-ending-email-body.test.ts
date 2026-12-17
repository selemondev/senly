import type { Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { buildEmailContent } from "@/core/queue/workers/worker.config";

const TRIAL_END = Date.parse("2026-10-16T09:00:00Z") / 1000;

interface TrialEndingOverrides {
	amount_due?: number;
	currency?: Currency;
	cancels_at_end?: boolean;
}

const trialEnding = (data: TrialEndingOverrides) =>
	buildEmailContent(
		"subscription.trial_ending",
		{
			subscription_id: "sub_1",
			trial_end: TRIAL_END,
			time_zone: "Africa/Nairobi",
			...data,
		},
		"Africa/Nairobi",
	);

describe("subscription.trial_ending email", () => {
	test("names the KES amount due on trial end", () => {
		const content = trialEnding({
			amount_due: 150_000,
		});

		expect(content.subject).toBe("Trial ends on 16 October 2026");
		expect(content.text).toBe(
			"The trial ends on 16 October 2026. The first payment of KES 1,500.00 is due that day.",
		);
	});

	test("formats non-KES trial ending amounts with formatMoney", () => {
		const content = trialEnding({
			amount_due: 2_500,
			currency: "USD",
		});

		expect(content.text).toBe(
			"The trial ends on 16 October 2026. The first payment of USD 25.00 is due that day.",
		);
	});

	test("says no payment is due when the first invoice is zero", () => {
		const content = trialEnding({
			amount_due: 0,
		});

		expect(content.text).toBe(
			"The trial ends on 16 October 2026. No payment is due that day.",
		);
	});

	test("says the subscription ends when the trial cancels at its end", () => {
		const content = trialEnding({
			amount_due: 150_000,
			cancels_at_end: true,
		});

		expect(content.text).toBe(
			"The trial ends on 16 October 2026. The subscription ends that day.",
		);
	});
});
