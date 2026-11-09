import { TestClockStatus } from "@senly/shared";
import { setup } from "xstate";

export const testClockMachine = setup({
	types: {} as { events: TestClockEvent },
	guards: {
		abortedFromReady: ({ event }) =>
			event.type === "ADVANCE_ABORTED" &&
			event.previous === TestClockStatus.READY,
		abortedFromFailed: ({ event }) =>
			event.type === "ADVANCE_ABORTED" &&
			event.previous === TestClockStatus.FAILED,
	},
}).createMachine({
	id: "testClock",
	initial: TestClockStatus.READY,
	states: {
		[TestClockStatus.READY]: {
			on: {
				ADVANCE: TestClockStatus.ADVANCING,
			},
		},
		[TestClockStatus.ADVANCING]: {
			on: {
				ADVANCE_SUCCEEDED: TestClockStatus.READY,
				ADVANCE_FAILED: TestClockStatus.FAILED,
				ADVANCE_LOST: TestClockStatus.FAILED,
				ADVANCE_ABORTED: [
					{ target: TestClockStatus.READY, guard: "abortedFromReady" },
					{ target: TestClockStatus.FAILED, guard: "abortedFromFailed" },
				],
			},
		},
		[TestClockStatus.FAILED]: {
			on: {
				ADVANCE: TestClockStatus.ADVANCING,
			},
		},
	},
});

export type TestClockEvent =
	| { type: "ADVANCE" }
	| { type: "ADVANCE_SUCCEEDED" }
	| { type: "ADVANCE_FAILED" }
	| { type: "ADVANCE_LOST" }
	| {
			type: "ADVANCE_ABORTED";
			previous: TestClockStatus.READY | TestClockStatus.FAILED;
	  };
