import { subscriptionLifecycle } from "@senly/machines/subscription/subscription.transition.machine";
import { describe, expect, it } from "vitest";

import { subscriptionStatusSchema } from "../../src/lanes/domain/contract";
import type { SubscriptionStatus } from "../../src/lanes/domain/contract";
import {
	MODIFIABLE_SUBSCRIPTION_STATUSES,
	cancelsAtPeriodEnd,
	subscriptionActionsFor,
} from "../src/routes/subscriptions/actions";
import type { SubscriptionAction } from "../src/routes/subscriptions/actions";

const OFFERED: Record<
	SubscriptionStatus,
	{ scheduled: SubscriptionAction[]; unscheduled: SubscriptionAction[] }
> = {
	ACTIVE: {
		unscheduled: ["cancel", "pause", "threshold"],
		scheduled: ["keep", "pause", "threshold"],
	},
	TRIALING: {
		unscheduled: ["cancel", "threshold"],
		scheduled: ["keep", "threshold"],
	},
	PAUSED: {
		unscheduled: ["resume", "cancel_now"],
		scheduled: ["resume", "cancel_now"],
	},
	PAST_DUE: { unscheduled: ["cancel_now"], scheduled: ["cancel_now"] },
	UNPAID: { unscheduled: ["cancel_now"], scheduled: ["cancel_now"] },
	INCOMPLETE: { unscheduled: ["cancel_now"], scheduled: ["cancel_now"] },
	CANCELED: { unscheduled: [], scheduled: [] },
	INCOMPLETE_EXPIRED: { unscheduled: [], scheduled: [] },
};

const cases = subscriptionStatusSchema.options.flatMap((status) => [
	[status, false, OFFERED[status].unscheduled] as const,
	[status, true, OFFERED[status].scheduled] as const,
]);

describe("subscriptionActionsFor", () => {
	it.each(cases)(
		"offers a %s subscription with cancelAtPeriodEnd %s: %j",
		(status, cancelAtPeriodEnd, expected) => {
			expect(subscriptionActionsFor(status, cancelAtPeriodEnd, "JPY")).toEqual(
				expected.map((action) => ({ action, disabledReason: null })),
			);
		},
	);

	it("disables only the threshold action without a plan currency", () => {
		expect(subscriptionActionsFor("ACTIVE", false, null)).toEqual([
			{ action: "cancel", disabledReason: null },
			{ action: "pause", disabledReason: null },
			{ action: "threshold", disabledReason: expect.any(String) },
		]);
	});

	it("only treats statuses the lifecycle can cancel as modifiable", () => {
		const cancelable: readonly string[] = subscriptionLifecycle.sources({
			type: "CANCEL",
		});
		const modifiable = subscriptionStatusSchema.options.filter(
			(status) => MODIFIABLE_SUBSCRIPTION_STATUSES[status],
		);
		expect(modifiable).toEqual(["TRIALING", "ACTIVE"]);
		for (const status of modifiable) expect(cancelable).toContain(status);
	});
});

describe("cancelsAtPeriodEnd", () => {
	it.each(subscriptionStatusSchema.options)(
		"reads the flag on a %s subscription only while it has not ended",
		(status) => {
			const ended = status === "CANCELED" || status === "INCOMPLETE_EXPIRED";
			expect(cancelsAtPeriodEnd({ status, cancelAtPeriodEnd: true })).toBe(
				!ended,
			);
			expect(cancelsAtPeriodEnd({ status, cancelAtPeriodEnd: false })).toBe(
				false,
			);
		},
	);
});
