import { setup } from "xstate";

export const payoutSendMachine = setup({
	types: {} as { events: PayoutSendEvent },
}).createMachine({
	id: "payout_send",
	initial: "not_processing",
	states: {
		not_processing: {
			on: {
				PROCESS: "unsent",
			},
		},
		unsent: {
			on: {
				REQUEST: "requested",
				FAIL_UNSENT: "not_processing",
			},
		},
		requested: {
			on: {
				ACK: "acknowledged",
				REJECT: "not_processing",
				RELEASE: "unsent",
				OUTCOME_UNKNOWN: "outcome_unknown",
			},
		},
		outcome_unknown: {
			on: {
				OUTCOME_UNKNOWN: "outcome_unknown",
				RESULT_NOT_RECEIVED: "reconciliation_pending",
			},
		},
		acknowledged: {
			on: {
				RESULT_NOT_RECEIVED: "reconciliation_pending",
			},
		},
		reconciliation_pending: {
			on: {
				RESULT_NOT_RECEIVED: "reconciliation_pending",
			},
		},
	},
});

/** The send state of a payout's M-PESA B2C request, read from the payout's status and provider metadata. */
export type PayoutSendState =
	| "not_processing"
	| "unsent"
	| "requested"
	| "outcome_unknown"
	| "acknowledged"
	| "reconciliation_pending";

export type PayoutSendEvent =
	| { type: "PROCESS" }
	| { type: "REQUEST" }
	| { type: "FAIL_UNSENT" }
	| { type: "ACK" }
	| { type: "REJECT" }
	| { type: "RELEASE" }
	| { type: "OUTCOME_UNKNOWN" }
	| { type: "RESULT_NOT_RECEIVED" };
