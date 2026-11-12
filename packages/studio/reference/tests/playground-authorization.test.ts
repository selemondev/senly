import { describe, expect, it } from "vitest";

import { refreshDelayMs } from "../src/lib/playground-authorization.ts";

describe("refreshDelayMs", () => {
	it("refreshes a minute before the token expires", () => {
		expect(refreshDelayMs(1_000_000 + 600_000, 1_000_000)).toBe(540_000);
	});

	it("never schedules sooner than 5 seconds, even for an expired token", () => {
		expect(refreshDelayMs(1_030_000, 1_000_000)).toBe(5_000);
		expect(refreshDelayMs(900_000, 1_000_000)).toBe(5_000);
	});

	it("does not schedule a refresh when no token was issued", () => {
		expect(refreshDelayMs(null, 1_000_000)).toBeNull();
	});
});
