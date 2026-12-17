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
	id: "idempotencyRecord",
	initial: IdempotencyRecordStatus.PENDING,
	states: {
		[IdempotencyRecordStatus.PENDING]: {
			on: {
				RECLAIM_EXPIRED_LOCK: IdempotencyRecordStatus.PENDING,
				COMPLETE: IdempotencyRecordStatus.COMPLETED,
				FAIL: IdempotencyRecordStatus.FAILED,
			},
		},
		[IdempotencyRecordStatus.COMPLETED]: { type: "final" },
		[IdempotencyRecordStatus.FAILED]: {
			on: {
				RECLAIM_UNREPLAYABLE: IdempotencyRecordStatus.PENDING,
			},
		},
	},
});

export type IdempotencyRecordEvent =
	| { type: "RECLAIM_EXPIRED_LOCK" }
	| { type: "COMPLETE" }
	| { type: "FAIL" }
	| { type: "RECLAIM_UNREPLAYABLE" };
