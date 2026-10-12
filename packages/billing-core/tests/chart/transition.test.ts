import { describe, expect, it } from "vitest";

import {
	computeUsageChartGeometry,
	type UsageChartGeometryInput,
} from "../../src/chart/geometry";
import {
	easeUsageChart,
	usageChartFrame,
	usageChartFrameOf,
} from "../../src/chart/transition";
import type { UsageChartDatum } from "../../src/chart/types";

// 548 x 238 leaves a 500 x 200 plot at (48, 8), so the baseline sits at y 208.
const size = { width: 548, height: 238, measureText: () => 10 };
const series = [
	{ key: "calls", label: "API calls" },
	{ key: "sms", label: "SMS" },
];

function geometry(
	data: UsageChartDatum[],
	overrides: Partial<UsageChartGeometryInput> = {},
) {
	return computeUsageChartGeometry({ data, series, ...size, ...overrides });
}

const before: UsageChartDatum[] = [
	{ date: "Mar 1", calls: 0, sms: 10 },
	{ date: "Mar 2", calls: 50, sms: 10 },
	{ date: "Mar 3", calls: 100, sms: 10 },
];
const after: UsageChartDatum[] = [
	{ date: "Mar 1", calls: 100, sms: 10 },
	{ date: "Mar 2", calls: 50, sms: 0 },
	{ date: "Mar 3", calls: 0, sms: 10 },
];

describe("easeUsageChart", () => {
	it("matches recharts' ease curve, values taken from recharts 3.10.1", () => {
		expect(easeUsageChart(0)).toBe(0);
		expect(easeUsageChart(0.25)).toBeCloseTo(0.4085105913553959, 12);
		expect(easeUsageChart(0.5)).toBeCloseTo(0.8024033875848569, 12);
		expect(easeUsageChart(0.9)).toBeCloseTo(0.9943164774845559, 12);
		expect(easeUsageChart(1)).toBe(1);
		expect(easeUsageChart(2)).toBe(1);
	});
});

describe("usageChartFrame", () => {
	it("ends exactly on the target paths", () => {
		const from = usageChartFrameOf(geometry(before));
		for (const type of ["area", "bar"] as const) {
			const to = geometry(after, { type });
			const frame = usageChartFrame(from, to, 1);
			expect(frame.areas.map((a) => [a.linePath, a.areaPath])).toEqual(
				to.areas.map((a) => [a.linePath, a.areaPath]),
			);
			expect(frame.bars.map((b) => b.bars.map((bar) => bar.path))).toEqual(
				to.bars.map((b) => b.bars.map((bar) => bar.path)),
			);
		}
	});

	it("reveals a new area series left to right from the first to the last point", () => {
		const to = geometry(before);
		const frame = usageChartFrame(null, to, 0.25);
		const calls = frame.areas[0]!;
		expect(calls.linePath).toBe(to.areas[0]!.linePath);
		// Points span x 48..548; the rect is as tall as the baseline plus the truncated 1.5px stroke.
		expect(calls.reveal).toEqual({ x: 48, y: 0, width: 125, height: 209 });
		expect(usageChartFrame(null, to, 1).areas[0]!.reveal).toBeNull();
	});

	it("moves matched area points and does not reveal existing series", () => {
		const from = usageChartFrameOf(geometry(before));
		const frame = usageChartFrame(from, geometry(after), 0.5);
		const points = frame.areas[0]!.points;
		expect(frame.areas[0]!.reveal).toBeNull();
		// calls goes 0 → 100 at Mar 1 (y 208 → 8) and 100 → 0 at Mar 3.
		expect(points[0]).toEqual({ x: 48, y: 108 });
		expect(points[2]).toEqual({ x: 548, y: 108 });
	});

	it("keeps gaps where the target value is missing", () => {
		const from = usageChartFrameOf(geometry(before));
		const gappy = after.map((datum, i) =>
			i === 1 ? { date: datum.date, sms: 0 } : datum,
		);
		const frame = usageChartFrame(from, geometry(gappy), 0.5);
		expect(frame.areas[0]!.points[1]!.y).toBeNull();
		expect(frame.areas[0]!.linePath.match(/M/g)).toHaveLength(2);
	});

	it("stretches previous points over a longer series by index", () => {
		const from = usageChartFrameOf(geometry(before.slice(0, 1)));
		const frame = usageChartFrame(from, geometry(before), 0.5);
		// One old point at x 298 (centred) is the start for all three new points.
		expect(frame.areas[0]!.points.map((p) => p.x)).toEqual([173, 298, 423]);
	});

	it("grows entering bars from the baseline", () => {
		const to = geometry(before, { type: "bar" });
		const frame = usageChartFrame(null, to, 0.5);
		const target = to.bars[0]!.bars.at(-1)!;
		const bar = frame.bars[0]!.bars.at(-1)!;
		expect(bar.height).toBeCloseTo(target.height / 2, 4);
		expect(bar.y).toBeCloseTo((208 + target.y) / 2, 4);
		expect(bar.x).toBe(target.x);
	});

	it("raises a segment that was zero from its stack position, not the baseline", () => {
		const from = usageChartFrameOf(geometry(after, { type: "bar" }));
		const to = geometry(before, { type: "bar" });
		// sms at Mar 2 is 0 in `after`, so it starts as a zero-height item on top of calls.
		const start = from.bars[1]!.items[1]!;
		expect(start.height).toBe(0);
		expect(start.y).toBe(from.bars[0]!.items[1]!.y);
		const frame = usageChartFrame(from, to, 0.5);
		const end = to.bars[1]!.bars.find((bar) => bar.index === 1)!;
		expect(frame.bars[1]!.items[1]!.y).toBeCloseTo((start.y + end.y) / 2, 4);
	});

	it("leaves zero-height items out of the drawn bars", () => {
		const frame = usageChartFrameOf(geometry(after, { type: "bar" }));
		expect(frame.bars[1]!.items).toHaveLength(3);
		expect(frame.bars[1]!.bars.map((bar) => bar.index)).toEqual([0, 2]);
	});
});
