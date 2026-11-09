import { setup } from "xstate";

export const refundReversalMachine = setup({
	types: {} as { events: RefundReversalEvent },
}).createMachine({
	id: "refund_reversal",
	initial: "not_processing",
	states: {
		not_processing: {
			on: {
				PROCESS: "unsent",
			},
		},
		unsent: {
			on: {
				WAIT_FOR_RECEIPT: "awaiting_receipt",
				REQUEST: "requested",
				FAIL_UNSENT: "not_processing",
			},
		},
		awaiting_receipt: {
			on: {
				WAIT_FOR_RECEIPT: "awaiting_receipt",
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
				FLAG_UNCONFIRMED: "unconfirmed",
			},
		},
		outcome_unknown: {
			on: {
				ACK: "acknowledged",
				REJECT: "not_processing",
				OUTCOME_UNKNOWN: "outcome_unknown",
				FLAG_UNCONFIRMED: "unconfirmed",
			},
		},
		unconfirmed: {
			on: {
				ACK: "reconciliation_pending",
				REJECT: "not_processing",
				RELEASE: "unsent",
				OUTCOME_UNKNOWN: "outcome_unknown",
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
		claimed_by_another_refund: {
			on: {
				RESULT_NOT_RECEIVED: "claimed_by_another_refund",
			},
		},
	},
});

/** The send state of a refund's M-PESA reversal request, read from the refund's status and provider metadata. */
export type RefundReversalState =
	| "not_processing"
	| "unsent"
	| "awaiting_receipt"
	| "requested"
	| "outcome_unknown"
	| "unconfirmed"
	| "acknowledged"
	| "reconciliation_pending"
	| "claimed_by_another_refund";

export type RefundReversalEvent =
	| { type: "PROCESS" }
	| { type: "WAIT_FOR_RECEIPT" }
	| { type: "REQUEST" }
	| { type: "FAIL_UNSENT" }
	| { type: "ACK" }
	| { type: "REJECT" }
	| { type: "RELEASE" }
	| { type: "OUTCOME_UNKNOWN" }
	| { type: "FLAG_UNCONFIRMED" }
	| { type: "RESULT_NOT_RECEIVED" };
