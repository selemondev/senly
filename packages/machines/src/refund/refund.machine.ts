import { RefundStatus } from "@senly/shared";
import { setup } from "xstate";

interface RefundMachineTypes {
	events?: RefundEvent;
}

const refundMachineTypes: RefundMachineTypes = {};

export const refundMachine = setup({
	types: refundMachineTypes,
	guards: {
		reversalClaimedByAnotherRefund: ({ event }) =>
			event.type === "CANCEL" && event.reversalClaimedByAnotherRefund === true,
	},
}).createMachine({
	id: "refund",
	initial: RefundStatus.PENDING,
	states: {
		[RefundStatus.PENDING]: {
			on: {
				PROCESS: {
					target: RefundStatus.PROCESSING,
					description:
						"the caller starts the refund, or a payment lands on a paid or void invoice",
				},
				CANCEL: {
					target: RefundStatus.CANCELED,
					description:
						"the caller cancels the refund, or its test clock is deleted",
				},
			},
		},
		[RefundStatus.PROCESSING]: {
			on: {
				REFUND_SUCCEEDED: {
					target: RefundStatus.SUCCEEDED,
					description: "M-PESA confirms the reversal",
				},
				REFUND_FAILED: {
					target: RefundStatus.FAILED,
					description:
						"M-PESA rejects or never answers the reversal, it cannot be sent, or another refund settles it",
				},
				CANCEL: {
					target: RefundStatus.CANCELED,
					guard: "reversalClaimedByAnotherRefund",
					description:
						"the caller cancels the refund after M-PESA reports another refund already reversed the payment",
				},
			},
		},
		[RefundStatus.FAILED]: {
			on: {
				RETRY: {
					target: RefundStatus.PROCESSING,
					description: "the caller starts the failed refund again",
				},
				CANCEL: {
					target: RefundStatus.CANCELED,
					description: "the caller cancels the failed refund",
				},
				REFUND_SUCCEEDED: {
					target: RefundStatus.SUCCEEDED,
					description: "a later M-PESA result shows the reversal went through",
				},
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
