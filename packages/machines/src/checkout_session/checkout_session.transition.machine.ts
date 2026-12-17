import { CheckoutSessionStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { CheckoutSessionEvent } from "./checkout_session.machine";
import { checkoutSessionMachine } from "./checkout_session.machine";

export const checkoutSessionLifecycle = defineLifecycle<
	CheckoutSessionStatus,
	CheckoutSessionEvent
>({
	machine: checkoutSessionMachine,
	name: "checkout session",
	subject: "a checkout session",
	errors: {
		[`COMPLETE:${CheckoutSessionStatus.COMPLETE}`]: {
			message: "Checkout session has already been completed",
			code: "CHECKOUT_SESSION_ALREADY_COMPLETE",
			status: 400,
		},
		[`COMPLETE:${CheckoutSessionStatus.EXPIRED}`]: {
			message: "Checkout session has expired and cannot be completed",
			code: "CHECKOUT_SESSION_EXPIRED",
			status: 400,
		},

		[`EXPIRE:${CheckoutSessionStatus.COMPLETE}`]: {
			message: "Checkout session has already been completed and cannot expire",
			code: "CHECKOUT_SESSION_ALREADY_COMPLETE",
			status: 400,
		},
		[`EXPIRE:${CheckoutSessionStatus.EXPIRED}`]: {
			message: "Checkout session is already expired",
			code: "CHECKOUT_SESSION_ALREADY_EXPIRED",
			status: 400,
		},
	},
});

export const transitionCheckoutSession = checkoutSessionLifecycle.transition;

export const canTransitionCheckoutSession = checkoutSessionLifecycle.can;
