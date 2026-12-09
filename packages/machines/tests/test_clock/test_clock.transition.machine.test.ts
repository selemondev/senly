import { ApiError } from "@senly/errors";
import { TestClockStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionTestClock,
	testClockLifecycle,
	transitionTestClock,
} from "../../src/test_clock/test_clock.transition.machine.js";

const { READY, ADVANCING, FAILED } = TestClockStatus;

describe("testClockLifecycle", () => {
	it("starts an advance from READY or FAILED", () => {
		expect(transitionTestClock(READY, { type: "ADVANCE" })).toBe(ADVANCING);
		expect(transitionTestClock(FAILED, { type: "ADVANCE" })).toBe(ADVANCING);
		expect(testClockLifecycle.sources({ type: "ADVANCE" })).toEqual([
			READY,
			FAILED,
		]);
	});

	it("settles an advance only from ADVANCING", () => {
		expect(transitionTestClock(ADVANCING, { type: "ADVANCE_SUCCEEDED" })).toBe(
			READY,
		);
		expect(transitionTestClock(ADVANCING, { type: "ADVANCE_FAILED" })).toBe(
			FAILED,
		);
		expect(transitionTestClock(ADVANCING, { type: "ADVANCE_LOST" })).toBe(
			FAILED,
		);
		for (const type of [
			"ADVANCE_SUCCEEDED",
			"ADVANCE_FAILED",
			"ADVANCE_LOST",
		] as const) {
			expect(testClockLifecycle.sources({ type })).toEqual([ADVANCING]);
		}
	});

	it("returns an aborted advance to the status it started from", () => {
		expect(
			transitionTestClock(ADVANCING, {
				type: "ADVANCE_ABORTED",
				previous: READY,
			}),
		).toBe(READY);
		expect(
			transitionTestClock(ADVANCING, {
				type: "ADVANCE_ABORTED",
				previous: FAILED,
			}),
		).toBe(FAILED);
		expect(
			testClockLifecycle.sources({ type: "ADVANCE_ABORTED", previous: READY }),
		).toEqual([ADVANCING]);
	});

	it("refuses a second advance with TEST_CLOCK_ADVANCING", () => {
		expect(canTransitionTestClock(ADVANCING, { type: "ADVANCE" })).toBe(false);
		try {
			transitionTestClock(ADVANCING, { type: "ADVANCE" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("TEST_CLOCK_ADVANCING");
				expect(error.statusCode).toBe(409);
			}
		}
	});

	it("refuses settling a clock that is not advancing", () => {
		for (const status of [READY, FAILED]) {
			expect(() =>
				transitionTestClock(status, { type: "ADVANCE_SUCCEEDED" }),
			).toThrow(ApiError);
			expect(canTransitionTestClock(status, { type: "ADVANCE_LOST" })).toBe(
				false,
			);
		}
	});

	it("lists every edge in its graph", () => {
		expect(testClockLifecycle.graph()).toEqual({
			id: "test_clock",
			initial: READY,
			createdIn: [READY],
			states: [
				{
					status: READY,
					final: false,
					on: [
						{
							event: "ADVANCE",
							target: ADVANCING,
							guard: null,
							description: "the caller advances the clock to a later time",
						},
					],
				},
				{
					status: ADVANCING,
					final: false,
					on: [
						{
							event: "ADVANCE_SUCCEEDED",
							target: READY,
							guard: null,
							description:
								"the clock reaches its target time after running every billing action due on the way",
						},
						{
							event: "ADVANCE_FAILED",
							target: FAILED,
							guard: null,
							description:
								"a billing action due during the advance fails, or the advance stops with an error",
						},
						{
							event: "ADVANCE_LOST",
							target: FAILED,
							guard: null,
							description:
								"the advance stops running and shows no progress after its time limit",
						},
						{
							event: "ADVANCE_ABORTED",
							target: READY,
							guard: "abortedFromReady",
							description:
								"starting the advance fails and the clock was ready before it",
						},
						{
							event: "ADVANCE_ABORTED",
							target: FAILED,
							guard: "abortedFromFailed",
							description:
								"starting the advance fails and the clock had failed before it",
						},
					],
				},
				{
					status: FAILED,
					final: false,
					on: [
						{
							event: "ADVANCE",
							target: ADVANCING,
							guard: null,
							description: "the caller advances the clock to a later time",
						},
					],
				},
			],
		});
	});
});
