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

describe("every payment intent (status, event) pair", () => {
	const S = PaymentIntentStatus;
	const events = [
		"CONFIRM",
		"CANCEL",
		"UPDATE",
		"PAYMENT_SUCCEEDED",
		"PAYMENT_FAILED",
		"INITIATION_UNSENT",
		"TRANSFER_INSTRUCTIONS_ISSUED",
		"TRANSFER_DROPPED",
		"TRANSFER_FAILED",
	] as const;
	const moves: Record<
		PaymentIntentStatus,
		Partial<Record<(typeof events)[number], PaymentIntentStatus>>
	> = {
		[S.REQUIRES_CONFIRMATION]: {
			CONFIRM: S.PROCESSING,
			CANCEL: S.CANCELED,
			UPDATE: S.REQUIRES_CONFIRMATION,
			PAYMENT_SUCCEEDED: S.SUCCEEDED,
			PAYMENT_FAILED: S.FAILED,
			TRANSFER_INSTRUCTIONS_ISSUED: S.REQUIRES_ACTION,
		},
		[S.PROCESSING]: {
			CANCEL: S.CANCELED,
			PAYMENT_SUCCEEDED: S.SUCCEEDED,
			PAYMENT_FAILED: S.FAILED,
			INITIATION_UNSENT: S.REQUIRES_CONFIRMATION,
			TRANSFER_DROPPED: S.REQUIRES_ACTION,
		},
		[S.REQUIRES_ACTION]: {
			CONFIRM: S.PROCESSING,
			CANCEL: S.CANCELED,
			UPDATE: S.REQUIRES_ACTION,
			PAYMENT_SUCCEEDED: S.SUCCEEDED,
			PAYMENT_FAILED: S.FAILED,
			TRANSFER_FAILED: S.REQUIRES_CONFIRMATION,
		},
		[S.SUCCEEDED]: {},
		[S.FAILED]: {
			CONFIRM: S.PROCESSING,
			CANCEL: S.CANCELED,
			UPDATE: S.FAILED,
			PAYMENT_SUCCEEDED: S.SUCCEEDED,
		},
		[S.CANCELED]: { PAYMENT_SUCCEEDED: S.SUCCEEDED },
	};
	const pairs = Object.values(S).flatMap((status) =>
		events.map((type) => [status, type, moves[status][type] ?? null] as const),
	);

	it("has exactly the moves in the table", () => {
		expect(
			Object.fromEntries(
				paymentIntentLifecycle
					.graph()
					.states.map((state) => [
						state.status,
						Object.fromEntries(
							state.on.map((edge) => [edge.event, edge.target]),
						),
					]),
			),
		).toEqual(moves);
	});

	it.each(pairs)("%s on %s gives %s", (status, type, expected) => {
		if (expected === null) {
			expect(canTransitionPaymentIntent(status, { type })).toBe(false);
			expect(() => transitionPaymentIntent(status, { type })).toThrow(ApiError);
		} else {
			expect(transitionPaymentIntent(status, { type })).toBe(expected);
		}
	});
});
