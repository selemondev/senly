import { ApiError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionSubscription,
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

	it("allows a self-transition (PAYMENT_FAILED in INCOMPLETE) without throwing", () => {
		expect(
			transitionSubscription(SubscriptionStatus.INCOMPLETE, {
				type: "PAYMENT_FAILED",
			}),
		).toBe(SubscriptionStatus.INCOMPLETE);
	});

	it("cancels an incomplete subscription", () => {
		expect(
			transitionSubscription(SubscriptionStatus.INCOMPLETE, { type: "CANCEL" }),
		).toBe(SubscriptionStatus.CANCELED);
	});

	it("throws the mapped error code for an invalid transition", () => {
		try {
			transitionSubscription(SubscriptionStatus.CANCELED, { type: "CANCEL" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).errorCode).toBe(
				"SUBSCRIPTION_ALREADY_CANCELED",
			);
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
			expect((error as ApiError).errorCode).toBe("INVALID_STATUS_TRANSITION");
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			transitionSubscription("bogus" as SubscriptionStatus, { type: "CANCEL" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).errorCode).toBe("INVALID_STATUS");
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
