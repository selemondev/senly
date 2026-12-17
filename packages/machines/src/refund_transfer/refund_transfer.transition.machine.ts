import { defineLifecycle } from "../lifecycle";
import type {
	RefundTransferEvent,
	RefundTransferState,
} from "./refund_transfer.machine";
import { refundTransferMachine } from "./refund_transfer.machine";

export const refundTransferLifecycle = defineLifecycle<
	RefundTransferState,
	RefundTransferEvent
>({
	machine: refundTransferMachine,
	name: "refund transfer",
	subject: "a refund transfer",
	alsoCreatedIn: ["awaiting_approval"],
	errors: {
		"ATTACH:awaiting_approval": {
			message:
				"The refund is waiting for operator approval; a transfer can be attached only after it is approved",
			code: "REFUND_AWAITING_APPROVAL",
			status: 409,
		},
		"ATTACH:checking": {
			message:
				"A transfer is already attached to the refund and is being checked",
			code: "REFUND_ALREADY_PROCESSING",
			status: 409,
		},
		"ATTACH:verified": {
			message: "Refund has already succeeded",
			code: "REFUND_ALREADY_SUCCEEDED",
			status: 400,
		},
		"APPROVE:awaiting_transfer": {
			message: "The refund is not waiting for approval",
			code: "REFUND_NOT_AWAITING_APPROVAL",
			status: 409,
		},
	},
});

export const transitionRefundTransfer = refundTransferLifecycle.transition;

export const canTransitionRefundTransfer = refundTransferLifecycle.can;
