import { ApiError } from "@senly/errors";
import { RefundStatus } from "@senly/shared";
import { createActor } from "xstate";
import type { RefundEvent } from "./refund.machine";
import { refundMachine } from "./refund.machine";

const REFUND_ERROR_MAP: Record<string, { message: string; code: string }> = {
	// PROCESS errors
	[`PROCESS:${RefundStatus.PROCESSING}`]: {
		message:
			"Refund is already being processed. Wait for the provider to respond.",
		code: "REFUND_ALREADY_PROCESSING",
	},
	[`PROCESS:${RefundStatus.SUCCEEDED}`]: {
		message: "Refund has already succeeded",
		code: "REFUND_ALREADY_SUCCEEDED",
	},
	[`PROCESS:${RefundStatus.FAILED}`]: {
		message: "Refund has failed. Use RETRY to process it again.",
		code: "REFUND_ALREADY_FAILED",
	},
	[`PROCESS:${RefundStatus.CANCELED}`]: {
		message: "Refund has been canceled and cannot be processed",
		code: "REFUND_ALREADY_CANCELED",
	},

	// CANCEL errors
	[`CANCEL:${RefundStatus.PROCESSING}`]: {
		message: "Refund is being processed and cannot be canceled",
		code: "REFUND_ALREADY_PROCESSING",
	},
	[`CANCEL:${RefundStatus.SUCCEEDED}`]: {
		message: "Refund has already succeeded and cannot be canceled",
		code: "REFUND_ALREADY_SUCCEEDED",
	},
	[`CANCEL:${RefundStatus.CANCELED}`]: {
		message: "Refund is already canceled",
		code: "REFUND_ALREADY_CANCELED",
	},

	// REFUND_SUCCEEDED errors
	[`REFUND_SUCCEEDED:${RefundStatus.PENDING}`]: {
		message: "Refund has not started processing — cannot mark as succeeded",
		code: "REFUND_NOT_PROCESSING",
	},
	[`REFUND_SUCCEEDED:${RefundStatus.SUCCEEDED}`]: {
		message: "Refund has already succeeded",
		code: "REFUND_ALREADY_SUCCEEDED",
	},
	[`REFUND_SUCCEEDED:${RefundStatus.FAILED}`]: {
		message: "Refund has failed — cannot mark as succeeded. Retry first.",
		code: "REFUND_ALREADY_FAILED",
	},
	[`REFUND_SUCCEEDED:${RefundStatus.CANCELED}`]: {
		message: "Refund has been canceled — cannot mark as succeeded",
		code: "REFUND_ALREADY_CANCELED",
	},

	// REFUND_FAILED errors
	[`REFUND_FAILED:${RefundStatus.PENDING}`]: {
		message: "Refund has not started processing — cannot mark as failed",
		code: "REFUND_NOT_PROCESSING",
	},
	[`REFUND_FAILED:${RefundStatus.SUCCEEDED}`]: {
		message: "Refund has already succeeded — cannot mark as failed",
		code: "REFUND_ALREADY_SUCCEEDED",
	},
	[`REFUND_FAILED:${RefundStatus.FAILED}`]: {
		message: "Refund has already failed",
		code: "REFUND_ALREADY_FAILED",
	},
	[`REFUND_FAILED:${RefundStatus.CANCELED}`]: {
		message: "Refund has been canceled — cannot mark as failed",
		code: "REFUND_ALREADY_CANCELED",
	},

	// RETRY errors
	[`RETRY:${RefundStatus.PENDING}`]: {
		message: "Refund has not been processed yet. Use PROCESS instead of RETRY.",
		code: "REFUND_NOT_FAILED",
	},
	[`RETRY:${RefundStatus.PROCESSING}`]: {
		message: "Refund is already being processed — cannot retry",
		code: "REFUND_ALREADY_PROCESSING",
	},
	[`RETRY:${RefundStatus.SUCCEEDED}`]: {
		message: "Refund has already succeeded — cannot retry",
		code: "REFUND_ALREADY_SUCCEEDED",
	},
	[`RETRY:${RefundStatus.CANCELED}`]: {
		message: "Refund has been canceled — cannot retry",
		code: "REFUND_ALREADY_CANCELED",
	},
};

const resolveRefundState = (currentStatus: RefundStatus) => {
	if (!(currentStatus in refundMachine.states)) {
		throw new ApiError(
			`Invalid refund status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return refundMachine.resolveState({ value: currentStatus });
};

export const transitionRefund = (
	currentStatus: RefundStatus,
	event: RefundEvent,
): RefundStatus => {
	const snapshot = resolveRefundState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = REFUND_ERROR_MAP[key];

		if (specific) {
			throw new ApiError(specific.message, specific.code, 400);
		}

		throw new ApiError(
			`Cannot '${event.type}' a refund in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			400,
		);
	}

	const actor = createActor(refundMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as RefundStatus;
};

export const canTransitionRefund = (
	currentStatus: RefundStatus,
	event: RefundEvent,
): boolean => resolveRefundState(currentStatus).can(event);
