import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchClock } from "../src/lib/use-now";

/** A page whose visibility the test flips, as a browser tab's would. */
class FakePage extends EventTarget {
	visibilityState: DocumentVisibilityState = "visible";

	set(state: DocumentVisibilityState): void {
		this.visibilityState = state;
		this.dispatchEvent(new Event("visibilitychange"));
	}
}

const MINUTE = 60_000;

/** Wall-clock times of every tick, as `HH:MM:SS` in UTC. */
const watch = (page: FakePage) => {
	const ticks: string[] = [];
	const stop = watchClock(
		MINUTE,
		(now) => ticks.push(now.toISOString().slice(11, 19)),
		page,
	);
	return { ticks, stop };
};

describe("watchClock", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-10-01T12:00:30Z"));
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("ticks on each whole minute of the wall clock, not a minute from start", () => {
		const { ticks } = watch(new FakePage());
		vi.advanceTimersByTime(29_999);
		expect(ticks).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(ticks).toEqual(["12:01:00"]);
		vi.advanceTimersByTime(2 * MINUTE);
		expect(ticks).toEqual(["12:01:00", "12:02:00", "12:03:00"]);
	});

	it("stays quiet while hidden and catches up the moment the page returns", () => {
		const page = new FakePage();
		const { ticks } = watch(page);
		page.set("hidden");
		vi.advanceTimersByTime(5 * MINUTE);
		expect(ticks).toEqual([]);

		vi.advanceTimersByTime(15_000);
		page.set("visible");
		expect(ticks).toEqual(["12:05:45"]);
		vi.advanceTimersByTime(15_000);
		expect(ticks).toEqual(["12:05:45", "12:06:00"]);
	});

	it("starts nothing for a page opened hidden until it is shown", () => {
		const page = new FakePage();
		page.visibilityState = "hidden";
		const { ticks } = watch(page);
		vi.advanceTimersByTime(3 * MINUTE);
		expect(ticks).toEqual([]);
		page.set("visible");
		expect(ticks).toEqual(["12:03:30"]);
	});

	it("stops ticking and stops listening once unsubscribed", () => {
		const page = new FakePage();
		const { ticks, stop } = watch(page);
		stop();
		vi.advanceTimersByTime(3 * MINUTE);
		page.set("hidden");
		page.set("visible");
		expect(ticks).toEqual([]);
	});
});
