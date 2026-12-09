import { ApiError } from "@senly/errors";
import { CheckoutSessionStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionCheckoutSession,
	transitionCheckoutSession,
} from "../../src/checkout_session/checkout_session.transition.machine.js";

describe("transitionCheckoutSession", () => {
	it("returns the new status for valid transitions", () => {
		expect(
			transitionCheckoutSession(CheckoutSessionStatus.OPEN, {
				type: "COMPLETE",
			}),
		).toBe(CheckoutSessionStatus.COMPLETE);
		expect(
			transitionCheckoutSession(CheckoutSessionStatus.OPEN, { type: "EXPIRE" }),
		).toBe(CheckoutSessionStatus.EXPIRED);
	});

	it("throws CHECKOUT_SESSION_ALREADY_COMPLETE for COMPLETE in COMPLETE", () => {
		try {
			transitionCheckoutSession(CheckoutSessionStatus.COMPLETE, {
				type: "COMPLETE",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("CHECKOUT_SESSION_ALREADY_COMPLETE");
		}
	});

	it("throws CHECKOUT_SESSION_EXPIRED for COMPLETE in EXPIRED", () => {
		try {
			transitionCheckoutSession(CheckoutSessionStatus.EXPIRED, {
				type: "COMPLETE",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("CHECKOUT_SESSION_EXPIRED");
		}
	});

	it("throws CHECKOUT_SESSION_ALREADY_COMPLETE for EXPIRE in COMPLETE", () => {
		try {
			transitionCheckoutSession(CheckoutSessionStatus.COMPLETE, {
				type: "EXPIRE",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("CHECKOUT_SESSION_ALREADY_COMPLETE");
		}
	});

	it("throws CHECKOUT_SESSION_ALREADY_EXPIRED for EXPIRE in EXPIRED", () => {
		try {
			transitionCheckoutSession(CheckoutSessionStatus.EXPIRED, {
				type: "EXPIRE",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("CHECKOUT_SESSION_ALREADY_EXPIRED");
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passes an invalid status string to test the runtime INVALID_STATUS guard.
			transitionCheckoutSession("bogus" as CheckoutSessionStatus, {
				type: "COMPLETE",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("INVALID_STATUS");
		}
	});
});

describe("canTransitionCheckoutSession", () => {
	it("returns true for valid transitions", () => {
		expect(
			canTransitionCheckoutSession(CheckoutSessionStatus.OPEN, {
				type: "COMPLETE",
			}),
		).toBe(true);
		expect(
			canTransitionCheckoutSession(CheckoutSessionStatus.OPEN, {
				type: "EXPIRE",
			}),
		).toBe(true);
	});

	it("returns false for invalid transitions", () => {
		expect(
			canTransitionCheckoutSession(CheckoutSessionStatus.COMPLETE, {
				type: "EXPIRE",
			}),
		).toBe(false);
		expect(
			canTransitionCheckoutSession(CheckoutSessionStatus.EXPIRED, {
				type: "COMPLETE",
			}),
		).toBe(false);
	});
});
