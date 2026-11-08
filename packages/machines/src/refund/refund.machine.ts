import { RefundStatus } from "@senly/shared";
import { createMachine } from "xstate";

export const refundMachine = createMachine({
	types: {} as { events: RefundEvent },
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
				CANCEL: {
					target: RefundStatus.CANCELED,
					guard: ({ event }) => event.reversalClaimedByAnotherRefund === true,
				},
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
	| { type: "CANCEL"; reversalClaimedByAnotherRefund?: boolean }
	| { type: "REFUND_SUCCEEDED" }
	| { type: "REFUND_FAILED" }
	| { type: "RETRY" };
