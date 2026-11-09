import { setup } from "xstate";

/** The `idempotency_records.status` values the server writes. */
export const IdempotencyRecordStatus = {
	PENDING: "pending",
	COMPLETED: "completed",
	FAILED: "failed",
} as const;

export type IdempotencyRecordStatus =
	(typeof IdempotencyRecordStatus)[keyof typeof IdempotencyRecordStatus];

export const idempotencyRecordMachine = setup({
	types: {} as { events: IdempotencyRecordEvent },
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
