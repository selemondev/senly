import { subscriptionLifecycle } from "@senly/machines/subscription/subscription.transition.machine";
import { SubscriptionStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	canApplySubscriptionEvent,
	DUNNING_EXHAUSTED_UNPAID_SOURCES,
	ENDED_SUBSCRIPTION_STATUSES,
	SCHEDULED_CANCEL_SOURCES,
} from "@/core/subscriptions/lifecycle";

describe("subscription guard sets", () => {
	test("scheduled cancel starts only from statuses CANCEL allows", () => {
		const cancelable = subscriptionLifecycle.sources({ type: "CANCEL" });
		for (const status of SCHEDULED_CANCEL_SOURCES) {
			expect(cancelable).toContain(status);
		}
	});

	test("exhausted dunning marks unpaid only from statuses MARK_UNPAID allows", () => {
		const markable = subscriptionLifecycle.sources({ type: "MARK_UNPAID" });
		for (const status of DUNNING_EXHAUSTED_UNPAID_SOURCES) {
			expect(markable).toContain(status);
		}
	});

	test("ended statuses are the machine's final states", () => {
		expect([...ENDED_SUBSCRIPTION_STATUSES].sort()).toEqual([
			SubscriptionStatus.CANCELED,
			SubscriptionStatus.INCOMPLETE_EXPIRED,
		]);
	});
});

describe("canApplySubscriptionEvent", () => {
	test("follows the machine for known statuses", () => {
		expect(
			canApplySubscriptionEvent(SubscriptionStatus.ACTIVE, { type: "PAUSE" }),
		).toBe(true);
		expect(
			canApplySubscriptionEvent(SubscriptionStatus.TRIALING, { type: "PAUSE" }),
		).toBe(false);
	});

	test("answers false for a value that is not a subscription status", () => {
		expect(canApplySubscriptionEvent("bogus", { type: "CANCEL" })).toBe(false);
	});
});
