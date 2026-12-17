import { setup } from "xstate";

const FAILED =
	"the provider reports the payment failed, or the attempt expires with no detected payment";
const SUPERSEDED = "a newer attempt replaces it";
const SUCCEEDED = "the payment is confirmed and booked";
const SUCCEEDED_LATE =
	"the payment is confirmed and booked after the attempt failed or was replaced";

const LIVE = {
	FAIL: { target: "FAILED", description: FAILED },
	SUPERSEDE: { target: "SUPERSEDED", description: SUPERSEDED },
	SETTLE: { target: "SUCCEEDED", description: SUCCEEDED },
} as const;

const LATE = {
	SETTLE_LATE: { target: "SUCCEEDED_LATE", description: SUCCEEDED_LATE },
} as const;

interface PaymentAttemptMachineTypes {
	events?: PaymentAttemptEvent;
}

const paymentAttemptMachineTypes: PaymentAttemptMachineTypes = {};

export const paymentAttemptMachine = setup({
	types: paymentAttemptMachineTypes,
}).createMachine({
	id: "payment_attempt",
	initial: "STARTED",
	states: {
		STARTED: {
			on: {
				ISSUE: {
					target: "PENDING",
					description:
						"the provider accepts the request and the payment instructions are saved",
				},
				SEND_UNKNOWN: {
					target: "OUTCOME_UNKNOWN",
					description:
						"the request to the provider fails, times out or gets no clear answer; it is never sent again",
				},
				...LIVE,
			},
		},
		PENDING: {
			on: { ...LIVE },
		},
		OUTCOME_UNKNOWN: {
			on: {
				REFERENCE_FOUND: {
					target: "PENDING",
					description: "the provider's reference for the attempt is found",
				},
				...LIVE,
			},
		},
		SUCCEEDED: {
			type: "final",
		},
		SUCCEEDED_LATE: {
			type: "final",
		},
		FAILED: {
			on: { ...LATE },
		},
		SUPERSEDED: {
			on: { ...LATE },
		},
	},
});

/** The status of one payment attempt, stored in `payment_attempts.status`. */
export type PaymentAttemptStatus =
	| "STARTED"
	| "PENDING"
	| "OUTCOME_UNKNOWN"
	| "SUCCEEDED"
	| "SUCCEEDED_LATE"
	| "FAILED"
	| "SUPERSEDED";

export type PaymentAttemptEvent =
	| { type: "ISSUE" }
	| { type: "SEND_UNKNOWN" }
	| { type: "REFERENCE_FOUND" }
	| { type: "FAIL" }
	| { type: "SUPERSEDE" }
	| { type: "SETTLE" }
	| { type: "SETTLE_LATE" };

/** An event that inserts a payment attempt row instead of moving an existing one. */
export type PaymentAttemptInsertEvent =
	| { type: "CREATE" }
	| { type: "CREATE_SETTLED" };
