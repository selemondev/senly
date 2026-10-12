import { describe, expect, it } from "vitest";

import {
	monotoneAreaPath,
	monotoneLinePath,
	roundedRectPath,
} from "../../src/chart/paths";

describe("monotoneLinePath", () => {
	it("is empty without points", () => {
		expect(monotoneLinePath([])).toBe("");
	});

	it("closes a lone point on itself", () => {
		expect(monotoneLinePath([{ x: 10, y: 20 }])).toBe("M10,20Z");
	});

	it("draws a straight segment between two points", () => {
		expect(
			monotoneLinePath([
				{ x: 0, y: 10 },
				{ x: 30, y: 40 },
			]),
		).toBe("M0,10L30,40");
	});

	// Expected strings come from recharts 3.10.1's vendored d3-shape, which leaves coordinates unrounded.
	it("matches d3's curveMonotoneX for three points", () => {
		expect(
			monotoneLinePath([
				{ x: 0, y: 100 },
				{ x: 50, y: 50 },
				{ x: 100, y: 0 },
			]),
		).toBe(
			"M0,100C16.666666666666668,83.33333333333333,33.33333333333333,66.66666666666667,50,50C66.66666666666667,33.33333333333333,83.33333333333333,16.666666666666668,100,0",
		);
	});

	it("never overshoots a flat run", () => {
		const path = monotoneLinePath([
			{ x: 0, y: 50 },
			{ x: 10, y: 0 },
			{ x: 20, y: 0 },
			{ x: 30, y: 50 },
		]);
		expect(path).not.toContain("-");
	});
});

describe("monotoneAreaPath", () => {
	it("closes down to the baseline", () => {
		expect(
			monotoneAreaPath(
				[
					{ x: 0, y: 10 },
					{ x: 30, y: 40 },
				],
				100,
			),
		).toBe("M0,10L30,40L30,100L0,100Z");
	});

	it("draws a lone point as a vertical sliver", () => {
		expect(monotoneAreaPath([{ x: 5, y: 10 }], 100)).toBe("M5,10L5,100Z");
	});

	it("runs back along the baseline as a reversed monotone curve, like d3's area", () => {
		expect(
			monotoneAreaPath(
				[
					{ x: 48, y: 170.03125 },
					{ x: 264, y: 71.75 },
					{ x: 480, y: 120.5 },
				],
				178,
			),
		).toBe(
			"M48,170.03125C120,120.890625,192,71.75,264,71.75C336,71.75,408,96.125,480,120.5L480,178C408,178,336,178,264,178C192,178,120,178,48,178Z",
		);
	});
});

describe("roundedRectPath", () => {
	it("draws a plain box without radius", () => {
		expect(roundedRectPath(1, 2, 10, 20)).toBe("M 1,2 h 10 v 20 h -10 Z");
	});

	it("rounds only the top corners", () => {
		expect(roundedRectPath(0, 0, 10, 20, [3, 3, 0, 0])).toBe(
			"M0,3A 3,3,0,0,1,3,0L 7,0A 3,3,0,0,1,10,3L 10,20L 0,20Z",
		);
	});

	it("clamps the radius to half the shorter side", () => {
		expect(roundedRectPath(0, 0, 10, 2, [3, 3, 0, 0])).toBe(
			"M0,1A 1,1,0,0,1,1,0L 9,0A 1,1,0,0,1,10,1L 10,2L 0,2Z",
		);
	});
});
