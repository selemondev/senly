import { ApiError } from "@senly/errors";
import { PaymentIntentStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionPaymentIntent,
	paymentIntentLifecycle,
	transitionPaymentIntent,
} from "../../src/payment_intent/payment_intent.transition.machine.js";

const errorOf = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(ApiError);
		return error as ApiError;
	}
	throw new Error("expected to throw");
};

describe("transitionPaymentIntent", () => {
	it("returns the new status for a valid transition", () => {
		expect(
			transitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "CONFIRM",
			}),
		).toBe(PaymentIntentStatus.PROCESSING);
	});

	it("allows a self-transition (UPDATE in REQUIRES_CONFIRMATION) without throwing", () => {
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

	it("records a provider success from every status but SUCCEEDED", () => {
		for (const status of [
			PaymentIntentStatus.REQUIRES_CONFIRMATION,
			PaymentIntentStatus.PROCESSING,
			PaymentIntentStatus.REQUIRES_ACTION,
			PaymentIntentStatus.FAILED,
			PaymentIntentStatus.CANCELED,
		]) {
			expect(
				transitionPaymentIntent(status, { type: "PAYMENT_SUCCEEDED" }),
			).toBe(PaymentIntentStatus.SUCCEEDED);
		}
	});

	it("records a provider failure from REQUIRES_CONFIRMATION, PROCESSING and REQUIRES_ACTION", () => {
		expect(paymentIntentLifecycle.sources({ type: "PAYMENT_FAILED" })).toEqual([
			PaymentIntentStatus.REQUIRES_CONFIRMATION,
			PaymentIntentStatus.PROCESSING,
			PaymentIntentStatus.REQUIRES_ACTION,
		]);
	});

	it("returns a PROCESSING intent whose prompt was never sent to REQUIRES_CONFIRMATION", () => {
		expect(
			transitionPaymentIntent(PaymentIntentStatus.PROCESSING, {
				type: "INITIATION_UNSENT",
			}),
		).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
		expect(
			paymentIntentLifecycle.sources({ type: "INITIATION_UNSENT" }),
		).toEqual([PaymentIntentStatus.PROCESSING]);
	});

	it("confirms from REQUIRES_CONFIRMATION, REQUIRES_ACTION and FAILED", () => {
		expect(paymentIntentLifecycle.sources({ type: "CONFIRM" })).toEqual([
			PaymentIntentStatus.REQUIRES_CONFIRMATION,
			PaymentIntentStatus.REQUIRES_ACTION,
			PaymentIntentStatus.FAILED,
		]);
	});

	it("throws the mapped error code for an invalid transition", () => {
		expect(
			errorOf(() =>
				transitionPaymentIntent(PaymentIntentStatus.SUCCEEDED, {
					type: "CONFIRM",
				}),
			).errorCode,
		).toBe("PAYMENT_INTENT_ALREADY_SUCCEEDED");
	});

	it("still rejects redelivery of PAYMENT_SUCCEEDED in SUCCEEDED (no self-loop)", () => {
		expect(
			errorOf(() =>
				transitionPaymentIntent(PaymentIntentStatus.SUCCEEDED, {
					type: "PAYMENT_SUCCEEDED",
				}),
			).errorCode,
		).toBe("PAYMENT_INTENT_ALREADY_SUCCEEDED");
	});

	it("refuses CONFIRM, CANCEL and UPDATE on a CANCELED intent with the canceled codes", () => {
		for (const type of ["CONFIRM", "CANCEL", "UPDATE"] as const) {
			const error = errorOf(() =>
				transitionPaymentIntent(PaymentIntentStatus.CANCELED, { type }),
			);
			expect({
				code: error.errorCode,
				status: Number(error.statusCode),
			}).toEqual({ code: "PAYMENT_INTENT_ALREADY_CANCELED", status: 400 });
		}
	});

	it("throws the generic INVALID_STATUS_TRANSITION when unmapped", () => {
		const error = errorOf(() =>
			transitionPaymentIntent(PaymentIntentStatus.REQUIRES_CONFIRMATION, {
				type: "INITIATION_UNSENT",
			}),
		);
		expect({ code: error.errorCode, status: Number(error.statusCode) }).toEqual(
			{ code: "INVALID_STATUS_TRANSITION", status: 409 },
		);
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		expect(
			errorOf(() =>
				transitionPaymentIntent("bogus" as PaymentIntentStatus, {
					type: "CONFIRM",
				}),
			).errorCode,
		).toBe("INVALID_STATUS");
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

	it("leaves SUCCEEDED as the only final status", () => {
		expect(
			paymentIntentLifecycle
				.graph()
				.states.filter((state) => state.final)
				.map((state) => state.status),
		).toEqual([PaymentIntentStatus.SUCCEEDED]);
	});
});
