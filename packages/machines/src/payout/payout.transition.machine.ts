import { PayoutStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { PayoutEvent } from "./payout.machine";
import { payoutMachine } from "./payout.machine";

export const payoutLifecycle = defineLifecycle<PayoutStatus, PayoutEvent>({
	machine: payoutMachine,
	name: "payout",
	subject: "a payout",
	errors: {
		[`PROCESS:${PayoutStatus.PROCESSING}`]: {
			message: "Payout is already being processed. Wait for M-PESA to respond.",
			code: "PAYOUT_ALREADY_PROCESSING",
			status: 409,
		},
		[`PROCESS:${PayoutStatus.SUCCEEDED}`]: {
			message: "Payout has already succeeded",
			code: "PAYOUT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`PROCESS:${PayoutStatus.FAILED}`]: {
			message:
				"Payout has failed and cannot be sent again. Create a new payout instead.",
			code: "PAYOUT_ALREADY_FAILED",
			status: 400,
		},
		[`PROCESS:${PayoutStatus.CANCELED}`]: {
			message: "Payout has been canceled and cannot be processed",
			code: "PAYOUT_ALREADY_CANCELED",
			status: 400,
		},

		[`CANCEL:${PayoutStatus.PROCESSING}`]: {
			message: "Payout is being processed and cannot be canceled",
			code: "PAYOUT_ALREADY_PROCESSING",
			status: 409,
		},
		[`CANCEL:${PayoutStatus.SUCCEEDED}`]: {
			message: "Payout has already succeeded and cannot be canceled",
			code: "PAYOUT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`CANCEL:${PayoutStatus.CANCELED}`]: {
			message: "Payout is already canceled",
			code: "PAYOUT_ALREADY_CANCELED",
			status: 400,
		},

		[`PAYOUT_SUCCEEDED:${PayoutStatus.PENDING}`]: {
			message: "Payout has not started processing — cannot mark as succeeded",
			code: "PAYOUT_NOT_PROCESSING",
			status: 400,
		},
		[`PAYOUT_SUCCEEDED:${PayoutStatus.SUCCEEDED}`]: {
			message: "Payout has already succeeded",
			code: "PAYOUT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`PAYOUT_SUCCEEDED:${PayoutStatus.CANCELED}`]: {
			message: "Payout has been canceled — cannot mark as succeeded",
			code: "PAYOUT_ALREADY_CANCELED",
			status: 400,
		},

		[`PAYOUT_FAILED:${PayoutStatus.PENDING}`]: {
			message: "Payout has not started processing — cannot mark as failed",
			code: "PAYOUT_NOT_PROCESSING",
			status: 400,
		},
		[`PAYOUT_FAILED:${PayoutStatus.SUCCEEDED}`]: {
			message: "Payout has already succeeded — cannot mark as failed",
			code: "PAYOUT_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`PAYOUT_FAILED:${PayoutStatus.FAILED}`]: {
			message: "Payout has already failed",
			code: "PAYOUT_ALREADY_FAILED",
			status: 400,
		},
		[`PAYOUT_FAILED:${PayoutStatus.CANCELED}`]: {
			message: "Payout has been canceled — cannot mark as failed",
			code: "PAYOUT_ALREADY_CANCELED",
			status: 400,
		},
	},
});

export const transitionPayout = payoutLifecycle.transition;

export const canTransitionPayout = payoutLifecycle.can;
