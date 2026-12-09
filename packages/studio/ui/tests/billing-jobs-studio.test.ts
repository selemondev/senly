import { describe, expect, it } from "vitest";

import { PAYMENT_TEMPLATES } from "../src/routes/jobs/templates";
import { advanceFailure } from "../src/routes/test-clocks/advance";

const SUBSCRIPTION_ID = "sub_0199a0a0-0000-7000-8000-000000000074";

describe("advance failure on an incomplete-expiry event", () => {
	it("labels the event and links the subscription", () => {
		expect(
			advanceFailure({
				code: "TEST_CLOCK_ADVANCE_FAILED",
				message: "The test clock stopped at an event that failed.",
				context: { event: { type: "incomplete_expiry", id: SUBSCRIPTION_ID } },
			}).event,
		).toEqual({
			type: "incomplete_expiry",
			label: "Incomplete subscription expiry",
			record: "Subscription",
			id: SUBSCRIPTION_ID,
			route: {
				to: "/subscriptions/$id",
				id: SUBSCRIPTION_ID,
				objectType: "subscription",
			},
		});
	});
});

describe("M-PESA job templates", () => {
	it.each(["payment_initiation", "status_check"])(
		"%s carries a string initiation_attempt",
		(id) => {
			const template = PAYMENT_TEMPLATES.find((entry) => entry.id === id);
			// SAFETY: payment_initiation and status_check templates always wrap payload in `{ data: { initiation_attempt } }`.
			const outer = template?.data as
				| { data?: { initiation_attempt?: string } }
				| undefined;
			expect(outer?.data?.initiation_attempt).toEqual(expect.any(String));
			expect(outer?.data?.initiation_attempt?.length ?? 0).toBeGreaterThan(0);
		},
	);
});
