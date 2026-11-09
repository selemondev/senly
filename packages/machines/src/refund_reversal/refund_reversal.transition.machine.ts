import { defineLifecycle } from "../lifecycle";
import type {
	RefundReversalEvent,
	RefundReversalState,
} from "./refund_reversal.machine";
import { refundReversalMachine } from "./refund_reversal.machine";

export const refundReversalLifecycle = defineLifecycle<
	RefundReversalState,
	RefundReversalEvent
>({
	machine: refundReversalMachine,
	name: "refund reversal",
	subject: "a refund reversal",
});

export const transitionRefundReversal = refundReversalLifecycle.transition;

export const canTransitionRefundReversal = refundReversalLifecycle.can;
