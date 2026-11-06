import { RefundStatus } from "@senly/shared";
import { createMachine } from "xstate";

export const refundMachine = createMachine({
	id: "refund",
	initial: RefundStatus.PENDING,
	states: {
		[RefundStatus.PENDING]: {
			on: {
				PROCESS: RefundStatus.PROCESSING,
				CANCEL: RefundStatus.CANCELED,
			},
		},
		[RefundStatus.PROCESSING]: {
			on: {
				REFUND_SUCCEEDED: RefundStatus.SUCCEEDED,
				REFUND_FAILED: RefundStatus.FAILED,
			},
		},
		[RefundStatus.FAILED]: {
			on: {
				RETRY: RefundStatus.PROCESSING,
				CANCEL: RefundStatus.CANCELED,
				REFUND_SUCCEEDED: RefundStatus.SUCCEEDED,
			},
		},
		[RefundStatus.SUCCEEDED]: {
			type: "final",
		},
		[RefundStatus.CANCELED]: {
			type: "final",
		},
	},
});

export type RefundEvent =
	| { type: "PROCESS" }
	| { type: "CANCEL" }
	| { type: "REFUND_SUCCEEDED" }
	| { type: "REFUND_FAILED" }
	| { type: "RETRY" };
