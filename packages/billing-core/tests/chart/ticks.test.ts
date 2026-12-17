import { describe, expect, it } from "vitest";

import { niceTicks, preserveEndTicks } from "../../src/chart/ticks";

describe("niceTicks", () => {
	it("steps a round range in quarters", () => {
		expect(niceTicks(0, 100)).toEqual([0, 25, 50, 75, 100]);
	});

	it("rounds the step up and extends the top tick past the data", () => {
		expect(niceTicks(0, 1234)).toEqual([0, 350, 700, 1050, 1400]);
	});

	it("keeps decimal steps free of float noise", () => {
		expect(niceTicks(0, 1.1)).toEqual([0, 0.3, 0.6, 0.9, 1.2]);
		expect(niceTicks(0, 0.07)).toEqual([0, 0.02, 0.04, 0.06, 0.08]);
	});

	it("gives an all-zero range a 0 to 4 scale", () => {
		expect(niceTicks(0, 0)).toEqual([0, 1, 2, 3, 4]);
	});

	it("centres a single non-zero value", () => {
		expect(niceTicks(5, 5)).toEqual([3, 4, 5, 6, 7]);
	});

	it("handles very large values", () => {
		expect(niceTicks(0, 1e12)).toEqual([0, 2.5e11, 5e11, 7.5e11, 1e12]);
	});

	it("returns nothing for non-finite bounds", () => {
		expect(niceTicks(0, Number.POSITIVE_INFINITY)).toEqual([]);
		expect(niceTicks(Number.NaN, 4)).toEqual([]);
	});
});

describe("preserveEndTicks", () => {
	const size = () => 20;

	it("pulls an overflowing last label inside the end", () => {
		const ticks = [{ coordinate: 10 }, { coordinate: 100 }];
		const kept = preserveEndTicks(ticks, {
			start: 0,
			end: 100,
			minTickGap: 5,
			size,
		});
		expect(kept.map((t) => t.labelCoordinate)).toEqual([10, 90]);
	});

	it("drops labels that would crowd the next kept one", () => {
		const ticks = [0, 15, 30, 45, 60].map((coordinate) => ({
			coordinate: coordinate + 20,
		}));
		const kept = preserveEndTicks(ticks, {
			start: 0,
			end: 100,
			minTickGap: 10,
			size,
		});
		expect(kept.map((t) => t.tick.coordinate)).toEqual([20, 50, 80]);
	});

	it("drops a first label that would overflow the start", () => {
		const ticks = [{ coordinate: 2 }, { coordinate: 50 }];
		const kept = preserveEndTicks(ticks, {
			start: 0,
			end: 100,
			minTickGap: 5,
			size,
		});
		expect(kept.map((t) => t.tick.coordinate)).toEqual([50]);
	});

	it("walks descending coordinates (a value axis) from the top", () => {
		const ticks = [200, 150, 100, 50, 8].map((coordinate) => ({
			coordinate,
		}));
		const kept = preserveEndTicks(ticks, {
			start: 0,
			end: 240,
			minTickGap: 5,
			size: () => 13,
		});
		expect(kept.map((t) => t.tick.coordinate)).toEqual([200, 150, 100, 50, 8]);
		expect(kept.at(-1)?.labelCoordinate).toBe(8);
	});
});
