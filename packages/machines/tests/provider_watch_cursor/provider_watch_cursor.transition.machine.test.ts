import { describe, expect, it } from "vitest";

import type { ProviderWatchCursorEvent } from "../../src/provider_watch_cursor/provider_watch_cursor.machine.js";
import { transitionProviderWatchCursor } from "../../src/provider_watch_cursor/provider_watch_cursor.transition.machine.js";

const pause: ProviderWatchCursorEvent = { type: "PAUSE" };
const resume: ProviderWatchCursorEvent = { type: "RESUME" };
const fail: ProviderWatchCursorEvent = { type: "FAIL" };
const recover: ProviderWatchCursorEvent = { type: "RECOVER" };

describe("providerWatchCursorLifecycle", () => {
	it.each([
		["ACTIVE", pause, "PAUSED"],
		["ACTIVE", fail, "FAILING"],
		["FAILING", recover, "ACTIVE"],
		["FAILING", pause, "PAUSED"],
		["PAUSED", resume, "ACTIVE"],
	] as const)("%s on %j gives %s", (state, event, expected) => {
		expect(transitionProviderWatchCursor(state, event)).toBe(expected);
	});

	it.each([
		["ACTIVE", resume],
		["ACTIVE", recover],
		["FAILING", resume],
		["FAILING", fail],
		["PAUSED", pause],
		["PAUSED", fail],
		["PAUSED", recover],
	] as const)("refuses %s on %j", (state, event) => {
		expect(() => transitionProviderWatchCursor(state, event)).toThrow(
			expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
		);
	});
});
