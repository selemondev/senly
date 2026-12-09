import { TestClockStatus } from "@senly/shared";
import { setup } from "xstate";

const ADVANCED = "the caller advances the clock to a later time";

interface TestClockMachineTypes {
	events?: TestClockEvent;
}

const testClockMachineTypes: TestClockMachineTypes = {};

export const testClockMachine = setup({
	types: testClockMachineTypes,
	guards: {
		abortedFromReady: ({ event }) =>
			event.type === "ADVANCE_ABORTED" &&
			event.previous === TestClockStatus.READY,
		abortedFromFailed: ({ event }) =>
			event.type === "ADVANCE_ABORTED" &&
			event.previous === TestClockStatus.FAILED,
	},
}).createMachine({
	id: "test_clock",
	initial: TestClockStatus.READY,
	states: {
		[TestClockStatus.READY]: {
			on: {
				ADVANCE: { target: TestClockStatus.ADVANCING, description: ADVANCED },
			},
		},
		[TestClockStatus.ADVANCING]: {
			on: {
				ADVANCE_SUCCEEDED: {
					target: TestClockStatus.READY,
					description:
						"the clock reaches its target time after running every billing action due on the way",
				},
				ADVANCE_FAILED: {
					target: TestClockStatus.FAILED,
					description:
						"a billing action due during the advance fails, or the advance stops with an error",
				},
				ADVANCE_LOST: {
					target: TestClockStatus.FAILED,
					description:
						"the advance stops running and shows no progress after its time limit",
				},
				ADVANCE_ABORTED: [
					{
						target: TestClockStatus.READY,
						guard: "abortedFromReady",
						description:
							"starting the advance fails and the clock was ready before it",
					},
					{
						target: TestClockStatus.FAILED,
						guard: "abortedFromFailed",
						description:
							"starting the advance fails and the clock had failed before it",
					},
				],
			},
		},
		[TestClockStatus.FAILED]: {
			on: {
				ADVANCE: { target: TestClockStatus.ADVANCING, description: ADVANCED },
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
