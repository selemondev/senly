import { ApiError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionSubscription,
	subscriptionLifecycle,
	transitionSubscription,
} from "../../src/subscription/subscription.transition.machine.js";

describe("transitionSubscription", () => {
	it("returns the new status for a valid transition", () => {
		expect(
			transitionSubscription(SubscriptionStatus.INCOMPLETE, {
				type: "PAYMENT_SUCCEEDED",
			}),
		).toBe(SubscriptionStatus.ACTIVE);
	});

	it("cancels an incomplete subscription", () => {
		expect(
			transitionSubscription(SubscriptionStatus.INCOMPLETE, { type: "CANCEL" }),
		).toBe(SubscriptionStatus.CANCELED);
	});

	it("expires an incomplete subscription", () => {
		expect(
			transitionSubscription(SubscriptionStatus.INCOMPLETE, { type: "EXPIRE" }),
		).toBe(SubscriptionStatus.INCOMPLETE_EXPIRED);
	});

	it("activates a trialing subscription when its trial ends", () => {
		expect(
			transitionSubscription(SubscriptionStatus.TRIALING, {
				type: "TRIAL_END",
			}),
		).toBe(SubscriptionStatus.ACTIVE);
	});

	it("marks an active or past-due subscription unpaid", () => {
		for (const status of [
			SubscriptionStatus.ACTIVE,
			SubscriptionStatus.PAST_DUE,
		]) {
			expect(transitionSubscription(status, { type: "MARK_UNPAID" })).toBe(
				SubscriptionStatus.UNPAID,
			);
		}
	});

	it("resumes a paused subscription to TRIALING while trial remains, else ACTIVE", () => {
		expect(
			transitionSubscription(SubscriptionStatus.PAUSED, {
				type: "RESUME",
				trialRemaining: true,
			}),
		).toBe(SubscriptionStatus.TRIALING);
		expect(
			transitionSubscription(SubscriptionStatus.PAUSED, {
				type: "RESUME",
				trialRemaining: false,
			}),
		).toBe(SubscriptionStatus.ACTIVE);
		expect(
			transitionSubscription(SubscriptionStatus.PAUSED, { type: "RESUME" }),
		).toBe(SubscriptionStatus.ACTIVE);
	});

	it("refuses PAUSE on a trialing subscription with the generic error", () => {
		try {
			transitionSubscription(SubscriptionStatus.TRIALING, { type: "PAUSE" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
				expect(Number(error.statusCode)).toBe(409);
			}
		}
	});

	it("throws the mapped error code for an invalid transition", () => {
		try {
			transitionSubscription(SubscriptionStatus.CANCELED, { type: "CANCEL" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("SUBSCRIPTION_ALREADY_CANCELED");
			}
		}
	});

	it("throws the generic INVALID_STATUS_TRANSITION when unmapped", () => {
		try {
			transitionSubscription(SubscriptionStatus.CANCELED, {
				type: "PAYMENT_SUCCEEDED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
			}
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passing an invalid status value to verify the runtime INVALID_STATUS guard.
			transitionSubscription("bogus" as SubscriptionStatus, { type: "CANCEL" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS");
			}
		}
	});
});

describe("canTransitionSubscription", () => {
	it("returns true for valid transitions", () => {
		expect(
			canTransitionSubscription(SubscriptionStatus.ACTIVE, { type: "PAUSE" }),
		).toBe(true);
	});

	it("returns false for invalid transitions", () => {
		expect(
			canTransitionSubscription(SubscriptionStatus.CANCELED, {
				type: "RESUME",
			}),
		).toBe(false);
	});
});

describe("subscriptionLifecycle.sources", () => {
	it("lists every status each event is allowed from", () => {
		expect(subscriptionLifecycle.sources({ type: "CANCEL" })).toEqual([
			SubscriptionStatus.INCOMPLETE,
			SubscriptionStatus.TRIALING,
			SubscriptionStatus.ACTIVE,
			SubscriptionStatus.PAST_DUE,
			SubscriptionStatus.UNPAID,
			SubscriptionStatus.PAUSED,
		]);
		expect(subscriptionLifecycle.sources({ type: "MARK_UNPAID" })).toEqual([
			SubscriptionStatus.ACTIVE,
			SubscriptionStatus.PAST_DUE,
		]);
		expect(subscriptionLifecycle.sources({ type: "PAUSE" })).toEqual([
			SubscriptionStatus.ACTIVE,
		]);
		expect(subscriptionLifecycle.sources({ type: "RESUME" })).toEqual([
			SubscriptionStatus.PAUSED,
		]);
		expect(subscriptionLifecycle.sources({ type: "EXPIRE" })).toEqual([
			SubscriptionStatus.INCOMPLETE,
		]);
		expect(subscriptionLifecycle.sources({ type: "TRIAL_END" })).toEqual([
			SubscriptionStatus.TRIALING,
		]);
	});
});

describe("subscriptionLifecycle.graph", () => {
	it("marks the guarded resume edge and the two final states", () => {
		const graph = subscriptionLifecycle.graph();
		const paused = graph.states.find(
			(state) => state.status === SubscriptionStatus.PAUSED,
		);
		expect(paused?.on).toContainEqual({
			event: "RESUME",
			target: SubscriptionStatus.TRIALING,
			guard: "trialRemaining",
			description: "the subscription is resumed before its trial ends",
		});
		expect(paused?.on).toContainEqual({
			event: "RESUME",
			target: SubscriptionStatus.ACTIVE,
			guard: null,
			description: "the subscription is resumed",
		});
		expect(
			graph.states.filter((state) => state.final).map((state) => state.status),
		).toEqual([
			SubscriptionStatus.INCOMPLETE_EXPIRED,
			SubscriptionStatus.CANCELED,
		]);
	});
});
