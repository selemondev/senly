import { RefundStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { RefundEvent } from "./refund.machine";
import { refundMachine } from "./refund.machine";

export const refundLifecycle = defineLifecycle<RefundStatus, RefundEvent>({
	machine: refundMachine,
	name: "refund",
	subject: "a refund",
	alsoCreatedIn: [RefundStatus.PROCESSING, RefundStatus.SUCCEEDED],
	errors: {
		[`PROCESS:${RefundStatus.PROCESSING}`]: {
			message:
				"Refund is already being processed. Wait for the provider to respond.",
			code: "REFUND_ALREADY_PROCESSING",
			status: 409,
		},
		[`PROCESS:${RefundStatus.SUCCEEDED}`]: {
			message: "Refund has already succeeded",
			code: "REFUND_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`PROCESS:${RefundStatus.FAILED}`]: {
			message: "Refund has failed. Use RETRY to process it again.",
			code: "REFUND_ALREADY_FAILED",
			status: 400,
		},
		[`PROCESS:${RefundStatus.CANCELED}`]: {
			message: "Refund has been canceled and cannot be processed",
			code: "REFUND_ALREADY_CANCELED",
			status: 400,
		},

		[`CANCEL:${RefundStatus.PROCESSING}`]: {
			message: "Refund is being processed and cannot be canceled",
			code: "REFUND_ALREADY_PROCESSING",
			status: 409,
		},
		[`CANCEL:${RefundStatus.SUCCEEDED}`]: {
			message: "Refund has already succeeded and cannot be canceled",
			code: "REFUND_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`CANCEL:${RefundStatus.CANCELED}`]: {
			message: "Refund is already canceled",
			code: "REFUND_ALREADY_CANCELED",
			status: 400,
		},

		[`REFUND_SUCCEEDED:${RefundStatus.PENDING}`]: {
			message: "Refund has not started processing — cannot mark as succeeded",
			code: "REFUND_NOT_PROCESSING",
			status: 400,
		},
		[`REFUND_SUCCEEDED:${RefundStatus.SUCCEEDED}`]: {
			message: "Refund has already succeeded",
			code: "REFUND_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`REFUND_SUCCEEDED:${RefundStatus.CANCELED}`]: {
			message: "Refund has been canceled — cannot mark as succeeded",
			code: "REFUND_ALREADY_CANCELED",
			status: 400,
		},

		[`REFUND_FAILED:${RefundStatus.PENDING}`]: {
			message: "Refund has not started processing — cannot mark as failed",
			code: "REFUND_NOT_PROCESSING",
			status: 400,
		},
		[`REFUND_FAILED:${RefundStatus.SUCCEEDED}`]: {
			message: "Refund has already succeeded — cannot mark as failed",
			code: "REFUND_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`REFUND_FAILED:${RefundStatus.FAILED}`]: {
			message: "Refund has already failed",
			code: "REFUND_ALREADY_FAILED",
			status: 400,
		},
		[`REFUND_FAILED:${RefundStatus.CANCELED}`]: {
			message: "Refund has been canceled — cannot mark as failed",
			code: "REFUND_ALREADY_CANCELED",
			status: 400,
		},

		[`RETRY:${RefundStatus.PENDING}`]: {
			message:
				"Refund has not been processed yet. Use PROCESS instead of RETRY.",
			code: "REFUND_NOT_FAILED",
			status: 400,
		},
		[`RETRY:${RefundStatus.PROCESSING}`]: {
			message: "Refund is already being processed — cannot retry",
			code: "REFUND_ALREADY_PROCESSING",
			status: 409,
		},
		[`RETRY:${RefundStatus.SUCCEEDED}`]: {
			message: "Refund has already succeeded — cannot retry",
			code: "REFUND_ALREADY_SUCCEEDED",
			status: 400,
		},
		[`RETRY:${RefundStatus.CANCELED}`]: {
			message: "Refund has been canceled — cannot retry",
			code: "REFUND_ALREADY_CANCELED",
			status: 400,
		},
	},
});

export const transitionRefund = refundLifecycle.transition;

export const canTransitionRefund = refundLifecycle.can;
