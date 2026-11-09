import { PaymentIntentStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { PaymentIntentEvent } from "./payment_intent.machine";
import { paymentIntentMachine } from "./payment_intent.machine";

export const paymentIntentLifecycle = defineLifecycle<
	PaymentIntentStatus,
	PaymentIntentEvent
>({
	machine: paymentIntentMachine,
	name: "payment intent",
	subject: "a payment intent",
	errors: {
		[`CONFIRM:${PaymentIntentStatus.PROCESSING}`]: {
			message:
				"Payment intent is already being processed. Wait for the provider to respond.",
			code: "PAYMENT_INTENT_ALREADY_PROCESSING",
			status: 409,
		},
		[`CONFIRM:${PaymentIntentStatus.SUCCEEDED}`]: {
			message: "Payment intent has already succeeded",
			code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`CONFIRM:${PaymentIntentStatus.CANCELED}`]: {
			message:
				"Payment intent has been canceled and cannot be confirmed. Create a new payment intent.",
			code: "PAYMENT_INTENT_ALREADY_CANCELED",
			status: 400,
		},

		[`CANCEL:${PaymentIntentStatus.SUCCEEDED}`]: {
			message:
				"Payment intent has already succeeded and cannot be canceled. Use refunds instead.",
			code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`CANCEL:${PaymentIntentStatus.CANCELED}`]: {
			message: "Payment intent is already canceled",
			code: "PAYMENT_INTENT_ALREADY_CANCELED",
			status: 400,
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
			status: 400,
		},
		[`UPDATE:${PaymentIntentStatus.CANCELED}`]: {
			message:
				"Payment intent has been canceled and cannot be updated. Create a new payment intent.",
			code: "PAYMENT_INTENT_ALREADY_CANCELED",
			status: 400,
		},

		[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.REQUIRES_CONFIRMATION}`]: {
			message:
				"Payment intent has not been confirmed yet — cannot mark as succeeded",
			code: "PAYMENT_INTENT_NOT_CONFIRMED",
			status: 400,
		},
		[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.REQUIRES_ACTION}`]: {
			message:
				"Payment intent requires action. Cannot mark as succeeded without processing",
			code: "PAYMENT_INTENT_REQUIRES_ACTION",
			status: 400,
		},
		[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.SUCCEEDED}`]: {
			message: "Payment intent has already succeeded",
			code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.FAILED}`]: {
			message:
				"Payment intent has failed — cannot mark as succeeded. Create a new payment intent.",
			code: "PAYMENT_INTENT_ALREADY_FAILED",
			status: 400,
		},
		[`PAYMENT_SUCCEEDED:${PaymentIntentStatus.CANCELED}`]: {
			message: "Payment intent has been canceled — cannot mark as succeeded",
			code: "PAYMENT_INTENT_ALREADY_CANCELED",
			status: 400,
		},

		[`PAYMENT_FAILED:${PaymentIntentStatus.REQUIRES_CONFIRMATION}`]: {
			message:
				"Payment intent has not been confirmed yet — cannot mark as failed",
			code: "PAYMENT_INTENT_NOT_CONFIRMED",
			status: 400,
		},
		[`PAYMENT_FAILED:${PaymentIntentStatus.REQUIRES_ACTION}`]: {
			message:
				"Payment intent requires action — cannot mark as failed without processing",
			code: "PAYMENT_INTENT_REQUIRES_ACTION",
			status: 400,
		},
		[`PAYMENT_FAILED:${PaymentIntentStatus.SUCCEEDED}`]: {
			message: "Payment intent has already succeeded — cannot mark as failed",
			code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`PAYMENT_FAILED:${PaymentIntentStatus.FAILED}`]: {
			message: "Payment intent has already failed",
			code: "PAYMENT_INTENT_ALREADY_FAILED",
			status: 400,
		},
		[`PAYMENT_FAILED:${PaymentIntentStatus.CANCELED}`]: {
			message: "Payment intent has been canceled — cannot mark as failed",
			code: "PAYMENT_INTENT_ALREADY_CANCELED",
			status: 400,
		},

		[`REQUIRES_ACTION:${PaymentIntentStatus.REQUIRES_CONFIRMATION}`]: {
			message:
				"Payment intent has not been confirmed yet — cannot require action",
			code: "PAYMENT_INTENT_NOT_CONFIRMED",
			status: 400,
		},
		[`REQUIRES_ACTION:${PaymentIntentStatus.REQUIRES_ACTION}`]: {
			message: "Payment intent already requires action",
			code: "PAYMENT_INTENT_ALREADY_REQUIRES_ACTION",
			status: 400,
		},
		[`REQUIRES_ACTION:${PaymentIntentStatus.SUCCEEDED}`]: {
			message: "Payment intent has already succeeded — cannot require action",
			code: "PAYMENT_INTENT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`REQUIRES_ACTION:${PaymentIntentStatus.FAILED}`]: {
			message: "Payment intent has already failed — cannot require action",
			code: "PAYMENT_INTENT_ALREADY_FAILED",
			status: 400,
		},
		[`REQUIRES_ACTION:${PaymentIntentStatus.CANCELED}`]: {
			message: "Payment intent has been canceled — cannot require action",
			code: "PAYMENT_INTENT_ALREADY_CANCELED",
			status: 400,
		},
	},
});

export const transitionPaymentIntent = paymentIntentLifecycle.transition;

export const canTransitionPaymentIntent = paymentIntentLifecycle.can;
