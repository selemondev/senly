import { describe, expect, it } from "vitest";

import {
	currentClock,
	fixedClock,
	now,
	nowUnix,
	realClock,
	runWithClock,
} from "@/core/context/clock";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

describe("clock scope", () => {
	it("uses real time outside a scope", () => {
		expect(currentClock()).toBe(realClock);
		expect(Math.abs(now().getTime() - Date.now())).toBeLessThan(50);
	});
	it("returns the frozen time inside a test clock scope, across awaits", async () => {
		const at = new Date("2030-01-31T00:00:00Z");
		await runWithClock(fixedClock("clock_1", at), async () => {
			await Promise.resolve();
			expect(now().toISOString()).toBe(at.toISOString());
			expect(nowUnix()).toBe(at.getTime() / 1000);
			expect(getCurrentUnixTimestamp()).toBe(at.getTime() / 1000);
			expect(currentClock().testClockId).toBe("clock_1");
		});
	});
	it("restores the outer clock after a nested scope", () => {
		const outer = fixedClock("a", new Date(1_000));
		runWithClock(outer, () => {
			runWithClock(fixedClock("b", new Date(2_000)), () =>
				expect(now().getTime()).toBe(2_000),
			);
			expect(now().getTime()).toBe(1_000);
		});
	});
	it("returns a fresh Date each call so callers can't mutate the frozen time", () => {
		runWithClock(fixedClock("a", new Date(1_000)), () => {
			now().setTime(5);
			expect(now().getTime()).toBe(1_000);
		});
	});
});
