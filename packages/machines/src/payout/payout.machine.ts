import { PayoutStatus } from "@senly/shared";
import { setup } from "xstate";

interface PayoutMachineTypes {
	events?: PayoutEvent;
}

const payoutMachineTypes: PayoutMachineTypes = {};

export const payoutMachine = setup({
	types: payoutMachineTypes,
}).createMachine({
	id: "payout",
	initial: PayoutStatus.PENDING,
	states: {
		[PayoutStatus.PENDING]: {
			on: {
				PROCESS: {
					target: PayoutStatus.PROCESSING,
					description: "the caller starts the payout",
				},
				CANCEL: {
					target: PayoutStatus.CANCELED,
					description: "the caller cancels a payout that was never sent",
				},
			},
		},
		[PayoutStatus.PROCESSING]: {
			on: {
				PAYOUT_SUCCEEDED: {
					target: PayoutStatus.SUCCEEDED,
					description: "M-PESA confirms the money reached the recipient",
				},
				PAYOUT_FAILED: {
					target: PayoutStatus.FAILED,
					description: "M-PESA refuses the payout or reports that it failed",
				},
			},
		},
		[PayoutStatus.FAILED]: {
			on: {
				CANCEL: {
					target: PayoutStatus.CANCELED,
					description: "the caller cancels the failed payout",
				},
				PAYOUT_SUCCEEDED: {
					target: PayoutStatus.SUCCEEDED,
					description: "a later M-PESA result shows the money was paid",
				},
			},
		},
		[PayoutStatus.SUCCEEDED]: {
			type: "final",
		},
		[PayoutStatus.CANCELED]: {
			type: "final",
		},
	},
});

export type PayoutEvent =
	| { type: "PROCESS" }
	| { type: "CANCEL" }
	| { type: "PAYOUT_SUCCEEDED" }
	| { type: "PAYOUT_FAILED" };
