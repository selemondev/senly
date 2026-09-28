import { describe, expect, it } from "vitest";

import { subscriptionStatusSchema } from "../../src/lanes/domain/contract";
import type { SubscriptionStatus } from "../../src/lanes/domain/contract";
import { subscriptionActionsFor } from "../src/routes/subscriptions/actions";
import type { SubscriptionAction } from "../src/routes/subscriptions/actions";

const OFFERED: Record<
	SubscriptionStatus,
	{ scheduled: SubscriptionAction[]; unscheduled: SubscriptionAction[] }
> = {
	ACTIVE: { unscheduled: ["cancel", "pause"], scheduled: ["keep", "pause"] },
	TRIALING: { unscheduled: ["cancel"], scheduled: ["keep"] },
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
			expect(subscriptionActionsFor(status, cancelAtPeriodEnd)).toEqual(
				expected.map((action) => ({ action, disabledReason: null })),
			);
		},
	);

	it("never offers a period-end cancel outside active and trialing", () => {
		// Only the renewal and trial-end jobs end a subscription marked this
		// way, and they read only those two statuses.
		for (const status of subscriptionStatusSchema.options) {
			if (status === "ACTIVE" || status === "TRIALING") continue;
			for (const flag of [false, true]) {
				const actions = subscriptionActionsFor(status, flag).map(
					(offer) => offer.action,
				);
				expect(actions).not.toContain("cancel");
				expect(actions).not.toContain("keep");
			}
		}
	});
});
