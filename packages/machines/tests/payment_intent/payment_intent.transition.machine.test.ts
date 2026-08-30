import { ApiError } from "@senly/errors";
import { PaymentIntentStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";
import {
	canTransitionPaymentIntent,
	transitionPaymentIntent,
} from "../../src/payment_intent/payment_intent.transition.machine.js";

describe("transitionPaymentIntent", () => {
	it("returns the new status for a valid transition", () => {
		expect(
			transitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "CONFIRM",
			}),
		).toBe(PaymentIntentStatus.PROCESSING);
	});

	it("allows a self-transition (UPDATE in REQUIRES_CONFIRMATION) without throwing", () => {
		// Regression test: self-loops must NOT be treated as invalid.
		expect(
			transitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "UPDATE",
			}),
		).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
	});

	it("allows UPDATE self-transition in REQUIRES_ACTION and FAILED", () => {
		expect(
			transitionPaymentIntent(PaymentIntentStatus.REQUIRES_ACTION, {
				type: "UPDATE",
			}),
		).toBe(PaymentIntentStatus.REQUIRES_ACTION);
		expect(
			transitionPaymentIntent(PaymentIntentStatus.FAILED, { type: "UPDATE" }),
		).toBe(PaymentIntentStatus.FAILED);
	});

	it("throws the mapped error code for an invalid transition", () => {
		try {
			transitionPaymentIntent(PaymentIntentStatus.SUCCEEDED, {
				type: "CONFIRM",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).errorCode).toBe(
				"PAYMENT_INTENT_ALREADY_SUCCEEDED",
			);
		}
	});

	it("still rejects redelivery of PAYMENT_SUCCEEDED in SUCCEEDED (no self-loop)", () => {
		expect(() =>
			transitionPaymentIntent(PaymentIntentStatus.SUCCEEDED, {
				type: "PAYMENT_SUCCEEDED",
			}),
		).toThrow(ApiError);
	});

	it("throws the generic INVALID_STATUS_TRANSITION when unmapped", () => {
		try {
			transitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "PAYMENT_SUCCEEDED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).errorCode).toBe(
				"PAYMENT_INTENT_NOT_CONFIRMED",
			);
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			transitionPaymentIntent("bogus" as PaymentIntentStatus, {
				type: "CONFIRM",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).errorCode).toBe("INVALID_STATUS");
		}
	});
});

describe("canTransitionPaymentIntent", () => {
	it("returns true for valid transitions and self-loops", () => {
		expect(
			canTransitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "CONFIRM",
			}),
		).toBe(true);
		expect(
			canTransitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "UPDATE",
			}),
		).toBe(true);
	});

	it("returns false for invalid transitions", () => {
		expect(
			canTransitionPaymentIntent(PaymentIntentStatus.SUCCEEDED, {
				type: "CONFIRM",
			}),
		).toBe(false);
	});
});
