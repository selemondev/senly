import { ApiError } from "@senly/errors";
import { PaymentIntentStatus } from "@senly/shared";
import { createActor } from "xstate";

import type { PaymentIntentEvent } from "./payment_intent.machine";
import { paymentIntentMachine } from "./payment_intent.machine";

const PAYMENT_INTENT_ERROR_MAP: Record<
	string,
	{ message: string; code: string; status?: 409 }
> = {
	[`CONFIRM:${PaymentIntentStatus.PROCESSING}`]: {
		message:
			"Payment intent is already being processed. Wait for the provider to respond.",
		code: "PAYMENT_INTENT_ALREADY_PROCESSING",
		status: 409,
	},
	[`CONFIRM:${PaymentIntentStatus.SUCCEEDED}`]: {
		message: "Payment intent has already succeeded",
		code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
	},
	[`CONFIRM:${PaymentIntentStatus.CANCELED}`]: {
		message:
			"Payment intent has been canceled and cannot be confirmed. Create a new payment intent.",
		code: "PAYMENT_INTENT_ALREADY_CANCELED",
	},

	[`CANCEL:${PaymentIntentStatus.SUCCEEDED}`]: {
		message:
			"Payment intent has already succeeded and cannot be canceled. Use refunds instead.",
		code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
	},
	[`CANCEL:${PaymentIntentStatus.CANCELED}`]: {
		message: "Payment intent is already canceled",
		code: "PAYMENT_INTENT_ALREADY_CANCELED",
	},

	[`UPDATE:${PaymentIntentStatus.PROCESSING}`]: {
		message:
			"Payment intent cannot be updated while processing. Wait for the provider to respond or cancel first.",
		code: "PAYMENT_INTENT_NOT_UPDATABLE",
		status: 409,
	},
	[`UPDATE:${PaymentIntentStatus.SUCCEEDED}`]: {
		message: "Payment intent has already succeeded and cannot be updated",
		code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
	},
	[`UPDATE:${PaymentIntentStatus.CANCELED}`]: {
		message:
			"Payment intent has been canceled and cannot be updated. Create a new payment intent.",
		code: "PAYMENT_INTENT_ALREADY_CANCELED",
	},

	[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.REQUIRES_CONFIRMATION}`]: {
		message:
			"Payment intent has not been confirmed yet — cannot mark as succeeded",
		code: "PAYMENT_INTENT_NOT_CONFIRMED",
	},
	[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.REQUIRES_ACTION}`]: {
		message:
			"Payment intent requires action. Cannot mark as succeeded without processing",
		code: "PAYMENT_INTENT_REQUIRES_ACTION",
	},
	[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.SUCCEEDED}`]: {
		message: "Payment intent has already succeeded",
		code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
	},
	[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.FAILED}`]: {
		message:
			"Payment intent has failed — cannot mark as succeeded. Create a new payment intent.",
		code: "PAYMENT_INTENT_ALREADY_FAILED",
	},
	[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.CANCELED}`]: {
		message: "Payment intent has been canceled — cannot mark as succeeded",
		code: "PAYMENT_INTENT_ALREADY_CANCELED",
	},

	[`PAYMENT_FAILED:${PaymentIntentStatus.REQUIRES_CONFIRMATION}`]: {
		message:
			"Payment intent has not been confirmed yet — cannot mark as failed",
		code: "PAYMENT_INTENT_NOT_CONFIRMED",
	},
	[`PAYMENT_FAILED:${PaymentIntentStatus.REQUIRES_ACTION}`]: {
		message:
			"Payment intent requires action — cannot mark as failed without processing",
		code: "PAYMENT_INTENT_REQUIRES_ACTION",
	},
	[`PAYMENT_FAILED:${PaymentIntentStatus.SUCCEEDED}`]: {
		message: "Payment intent has already succeeded — cannot mark as failed",
		code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
	},
	[`PAYMENT_FAILED:${PaymentIntentStatus.FAILED}`]: {
		message: "Payment intent has already failed",
		code: "PAYMENT_INTENT_ALREADY_FAILED",
	},
	[`PAYMENT_FAILED:${PaymentIntentStatus.CANCELED}`]: {
		message: "Payment intent has been canceled — cannot mark as failed",
		code: "PAYMENT_INTENT_ALREADY_CANCELED",
	},

	[`REQUIRES_ACTION:${PaymentIntentStatus.REQUIRES_CONFIRMATION}`]: {
		message:
			"Payment intent has not been confirmed yet — cannot require action",
		code: "PAYMENT_INTENT_NOT_CONFIRMED",
	},
	[`REQUIRES_ACTION:${PaymentIntentStatus.REQUIRES_ACTION}`]: {
		message: "Payment intent already requires action",
		code: "PAYMENT_INTENT_ALREADY_REQUIRES_ACTION",
	},
	[`REQUIRES_ACTION:${PaymentIntentStatus.SUCCEEDED}`]: {
		message: "Payment intent has already succeeded — cannot require action",
		code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
	},
	[`REQUIRES_ACTION:${PaymentIntentStatus.FAILED}`]: {
		message: "Payment intent has already failed — cannot require action",
		code: "PAYMENT_INTENT_ALREADY_FAILED",
	},
	[`REQUIRES_ACTION:${PaymentIntentStatus.CANCELED}`]: {
		message: "Payment intent has been canceled — cannot require action",
		code: "PAYMENT_INTENT_ALREADY_CANCELED",
	},
};

const resolvePaymentIntentState = (currentStatus: PaymentIntentStatus) => {
	if (!(currentStatus in paymentIntentMachine.states)) {
		throw new ApiError(
			`Invalid payment intent status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return paymentIntentMachine.resolveState({ value: currentStatus });
};

export const transitionPaymentIntent = (
	currentStatus: PaymentIntentStatus,
	event: PaymentIntentEvent,
): PaymentIntentStatus => {
	const snapshot = resolvePaymentIntentState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = PAYMENT_INTENT_ERROR_MAP[key];

		if (specific) {
			throw specific.status === 409
				? new ApiError(specific.message, specific.code, 409, {
						status: currentStatus,
					})
				: new ApiError(specific.message, specific.code, 400);
		}

		throw new ApiError(
			`Cannot '${event.type}' a payment intent in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			409,
			{ status: currentStatus },
		);
	}

	const actor = createActor(paymentIntentMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as PaymentIntentStatus;
};

export const canTransitionPaymentIntent = (
	currentStatus: PaymentIntentStatus,
	event: PaymentIntentEvent,
): boolean => resolvePaymentIntentState(currentStatus).can(event);
