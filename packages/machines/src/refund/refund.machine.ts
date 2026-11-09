import { RefundStatus } from "@senly/shared";
import { setup } from "xstate";

const CANCELED = "the refund is canceled";

export const refundMachine = setup({
	types: {} as { events: RefundEvent },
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
						"the refund is processed and the reversal is sent to M-PESA",
				},
				CANCEL: { target: RefundStatus.CANCELED, description: CANCELED },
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
						"M-PESA reports the reversal failed, or the reversal cannot be sent",
				},
				CANCEL: {
					target: RefundStatus.CANCELED,
					guard: "reversalClaimedByAnotherRefund",
					description:
						"the refund is canceled while another refund holds its reversal",
				},
			},
		},
		[RefundStatus.FAILED]: {
			on: {
				RETRY: {
					target: RefundStatus.PROCESSING,
					description: "the refund is processed again",
				},
				CANCEL: { target: RefundStatus.CANCELED, description: CANCELED },
				REFUND_SUCCEEDED: {
					target: RefundStatus.SUCCEEDED,
					description: "a status check shows M-PESA reversed the amount",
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
