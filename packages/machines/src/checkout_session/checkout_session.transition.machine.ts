import { ApiError } from "@senly/errors";
import { CheckoutSessionStatus } from "@senly/shared";
import { createActor } from "xstate";
import type { CheckoutSessionEvent } from "./checkout_session.machine";
import { checkoutSessionMachine } from "./checkout_session.machine";

const CHECKOUT_SESSION_ERROR_MAP: Record<
	string,
	{ message: string; code: string }
> = {
	// COMPLETE errors
	[`COMPLETE:${CheckoutSessionStatus.COMPLETE}`]: {
		message: "Checkout session has already been completed",
		code: "CHECKOUT_SESSION_ALREADY_COMPLETE",
	},
	[`COMPLETE:${CheckoutSessionStatus.EXPIRED}`]: {
		message: "Checkout session has expired and cannot be completed",
		code: "CHECKOUT_SESSION_EXPIRED",
	},

	// EXPIRE errors
	[`EXPIRE:${CheckoutSessionStatus.COMPLETE}`]: {
		message: "Checkout session has already been completed and cannot expire",
		code: "CHECKOUT_SESSION_ALREADY_COMPLETE",
	},
	[`EXPIRE:${CheckoutSessionStatus.EXPIRED}`]: {
		message: "Checkout session is already expired",
		code: "CHECKOUT_SESSION_ALREADY_EXPIRED",
	},
};

const resolveCheckoutSessionState = (currentStatus: CheckoutSessionStatus) => {
	if (!(currentStatus in checkoutSessionMachine.states)) {
		throw new ApiError(
			`Invalid checkout session status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return checkoutSessionMachine.resolveState({ value: currentStatus });
};

export const transitionCheckoutSession = (
	currentStatus: CheckoutSessionStatus,
	event: CheckoutSessionEvent,
): CheckoutSessionStatus => {
	const snapshot = resolveCheckoutSessionState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = CHECKOUT_SESSION_ERROR_MAP[key];

		if (specific) {
			throw new ApiError(specific.message, specific.code, 400);
		}

		throw new ApiError(
			`Cannot '${event.type}' a checkout session in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			400,
		);
	}

	const actor = createActor(checkoutSessionMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as CheckoutSessionStatus;
};

export const canTransitionCheckoutSession = (
	currentStatus: CheckoutSessionStatus,
	event: CheckoutSessionEvent,
): boolean => resolveCheckoutSessionState(currentStatus).can(event);
