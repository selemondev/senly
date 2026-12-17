import { SubscriptionScheduleStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionSubscriptionSchedule,
	subscriptionScheduleLifecycle,
	transitionSubscriptionSchedule,
} from "../../src/subscription_schedule/subscription_schedule.transition.machine.js";

describe("subscriptionScheduleLifecycle", () => {
	it("stays PENDING after a phase until the final one completes it", () => {
		expect(
			transitionSubscriptionSchedule(SubscriptionScheduleStatus.PENDING, {
				type: "APPLY_PHASE",
				finalPhase: false,
			}),
		).toBe(SubscriptionScheduleStatus.PENDING);
		expect(
			transitionSubscriptionSchedule(SubscriptionScheduleStatus.PENDING, {
				type: "APPLY_PHASE",
				finalPhase: true,
			}),
		).toBe(SubscriptionScheduleStatus.COMPLETED);
	});

	it("keeps a PENDING schedule PENDING after an edit", () => {
		expect(
			transitionSubscriptionSchedule(SubscriptionScheduleStatus.PENDING, {
				type: "EDIT",
			}),
		).toBe(SubscriptionScheduleStatus.PENDING);
		for (const status of [
			SubscriptionScheduleStatus.COMPLETED,
			SubscriptionScheduleStatus.FAILED,
			SubscriptionScheduleStatus.CANCELED,
		]) {
			expect(canTransitionSubscriptionSchedule(status, { type: "EDIT" })).toBe(
				false,
			);
		}
	});

	it("edits, fails and cancels only a PENDING schedule", () => {
		for (const event of [
			{ type: "EDIT" },
			{ type: "FAIL" },
			{ type: "CANCEL" },
		] as const) {
			expect(subscriptionScheduleLifecycle.sources(event)).toEqual([
				SubscriptionScheduleStatus.PENDING,
			]);
		}
		expect(
			canTransitionSubscriptionSchedule(SubscriptionScheduleStatus.CANCELED, {
				type: "CANCEL",
			}),
		).toBe(false);
	});
});
