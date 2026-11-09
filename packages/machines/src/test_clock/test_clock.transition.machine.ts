import { TestClockStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { TestClockEvent } from "./test_clock.machine";
import { testClockMachine } from "./test_clock.machine";

export const testClockLifecycle = defineLifecycle<
	TestClockStatus,
	TestClockEvent
>({
	machine: testClockMachine,
	name: "test clock",
	subject: "a test clock",
	errors: {
		[`ADVANCE:${TestClockStatus.ADVANCING}`]: {
			message:
				"This test clock is already advancing. Wait for test_clock.ready, then advance again.",
			code: "TEST_CLOCK_ADVANCING",
			status: 409,
		},
	},
});

export const transitionTestClock = testClockLifecycle.transition;

export const canTransitionTestClock = testClockLifecycle.can;
