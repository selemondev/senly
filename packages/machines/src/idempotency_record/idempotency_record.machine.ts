import { setup } from "xstate";

/** The `idempotency_records.status` values the server writes. */
export const IdempotencyRecordStatus = {
	PENDING: "pending",
	COMPLETED: "completed",
	FAILED: "failed",
} as const;

export type IdempotencyRecordStatus =
	(typeof IdempotencyRecordStatus)[keyof typeof IdempotencyRecordStatus];

interface IdempotencyRecordMachineTypes {
	events?: IdempotencyRecordEvent;
}

const idempotencyRecordMachineTypes: IdempotencyRecordMachineTypes = {};

export const idempotencyRecordMachine = setup({
	types: idempotencyRecordMachineTypes,
}).createMachine({
	id: "idempotency_record",
	initial: IdempotencyRecordStatus.PENDING,
	states: {
		[IdempotencyRecordStatus.PENDING]: {
			on: {
				RECLAIM_EXPIRED_LOCK: {
					target: IdempotencyRecordStatus.PENDING,
					description:
						"a retry takes over an in-progress idempotency key after its lock expires",
				},
				COMPLETE: {
					target: IdempotencyRecordStatus.COMPLETED,
					description:
						"the request finishes and stores its replayable response",
				},
				FAIL: {
					target: IdempotencyRecordStatus.FAILED,
					description: "the request fails and records the failure state",
				},
			},
		},
		[IdempotencyRecordStatus.COMPLETED]: { type: "final" },
		[IdempotencyRecordStatus.FAILED]: {
			on: {
				RECLAIM_UNREPLAYABLE: {
					target: IdempotencyRecordStatus.PENDING,
					description:
						"a retry reopens a failed record that stored no replayable response",
				},
			},
		},
	},
});

export type IdempotencyRecordEvent =
	| { type: "RECLAIM_EXPIRED_LOCK" }
	| { type: "COMPLETE" }
	| { type: "FAIL" }
	| { type: "RECLAIM_UNREPLAYABLE" };
