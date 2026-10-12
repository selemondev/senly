import { describe, expect, it } from "vitest";

import {
	computeUsageChartGeometry,
	tooltipPosition,
	type UsageChartGeometryInput,
	usageChartYAxisWidth,
} from "../../src/chart/geometry";
import type { UsageChartDatum, UsageChartSeries } from "../../src/chart/types";

// 548 x 238 leaves a 500 x 200 plot at (48, 8) after the y-axis and x-axis bands.
const size = { width: 548, height: 238, measureText: () => 10 };
const calls = [{ key: "calls", label: "API calls" }];

function geometry(
	data: UsageChartDatum[],
	overrides: Partial<UsageChartGeometryInput> = {},
) {
	return computeUsageChartGeometry({
		data,
		series: calls,
		...size,
		...overrides,
	});
}

const rising: UsageChartDatum[] = [
	{ date: "Mar 1", calls: 0 },
	{ date: "Mar 2", calls: 50 },
	{ date: "Mar 3", calls: 100 },
];

describe("computeUsageChartGeometry layout", () => {
	it("reserves the axis bands around the plot", () => {
		expect(geometry(rising).plot).toEqual({
			x: 48,
			y: 8,
			width: 500,
			height: 200,
		});
	});

	it("labels the value axis with rounded ticks right-aligned before the plot", () => {
		const g = geometry(rising, { formatValue: (v) => `${v} calls` });
		expect(g.domain).toEqual([0, 100]);
		expect(g.yTicks.map((t) => [t.label, t.y])).toEqual([
			["0 calls", 208],
			["25 calls", 158],
			["50 calls", 108],
			["75 calls", 58],
			["100 calls", 8],
		]);
		expect(g.yTicks.every((t) => t.labelX === 34)).toBe(true);
	});

	it("draws a grid line per value tick, including the plot edges", () => {
		expect(geometry(rising).gridLines).toEqual([8, 58, 108, 158, 208]);
	});

	it("widens the value axis to fit its longest label", () => {
		const g = geometry([{ date: "Mar 1", calls: 2_000_000 }], {
			measureText: (text) => text.length * 7,
		});
		expect(g.yTicks.at(-1)?.label).toBe("2,000,000");
		// 9 characters at 7px, plus the 6px tick, 8px margin and 4px inset.
		expect(g.plot.x).toBe(81);
		expect(g.plot.width).toBe(548 - 81);
		expect(
			usageChartYAxisWidth({
				data: [{ date: "Mar 1", calls: 2_000_000 }],
				series: calls,
				measureText: (text) => text.length * 7,
			}),
		).toBe(81);
	});

	it("thins value labels when the plot is too short for all of them", () => {
		const g = geometry(rising, { height: 68 });
		expect(g.yTicks.length).toBeLessThan(5);
		expect(g.yTicks.at(-1)?.value).toBe(100);
		expect(g.gridLines).toContain(g.plot.y + g.plot.height);
	});

	it("puts date labels under each point and pulls the last one inside", () => {
		const g = geometry(rising);
		expect(g.xTicks.map((t) => [t.label, t.x, t.labelX])).toEqual([
			["Mar 1", 48, 48],
			["Mar 2", 298, 298],
			["Mar 3", 548, 543],
		]);
		expect(g.xTicks[0]?.labelY).toBe(222);
	});

	it("skips date labels that would collide", () => {
		const data = Array.from({ length: 30 }, (_, i) => ({
			date: `Mar ${i + 1}`,
			calls: i,
		}));
		const g = geometry(data, { measureText: (text) => text.length * 7 });
		expect(g.xTicks.length).toBeLessThan(30);
		expect(g.xTicks.at(-1)?.label).toBe("Mar 30");
		for (let i = 1; i < g.xTicks.length; i++) {
			const gap = (g.xTicks[i]?.labelX ?? 0) - (g.xTicks[i - 1]?.labelX ?? 0);
			expect(gap).toBeGreaterThanOrEqual(24 + 6 * 7);
		}
	});
});

describe("area mode", () => {
	it("plots each value against the scaled axis", () => {
		const [area] = geometry(rising).areas;
		expect(area?.points).toEqual([
			{ x: 48, y: 208, value: 0 },
			{ x: 298, y: 108, value: 50 },
			{ x: 548, y: 8, value: 100 },
		]);
		expect(area?.linePath.startsWith("M48,208C")).toBe(true);
		expect(
			area?.areaPath.endsWith(
				"L548,208C464.6666666666667,208,381.3333333333333,208,298,208C214.66666666666669,208,131.33333333333331,208,48,208Z",
			),
		).toBe(true);
		expect(area?.series.colorVar).toBe("var(--color-calls)");
	});

	it("centres a single point and draws no visible stroke", () => {
		const g = geometry([{ date: "Mar 1", calls: 40 }]);
		expect(g.categoryX).toEqual([298]);
		expect(g.areas[0]?.linePath).toMatch(/^M298,[\d.]+Z$/);
		expect(g.indexAt(60, 100)).toBe(0);
	});

	it("breaks the line where a value is missing", () => {
		const g = geometry([
			{ date: "a", calls: 10 },
			{ date: "b", calls: 20 },
			{ date: "c", calls: "" },
			{ date: "d", calls: 30 },
			{ date: "e", calls: "40" },
		]);
		const area = g.areas[0];
		expect(area?.points[2]).toBeNull();
		expect(area?.linePath.match(/M/g)).toHaveLength(2);
		expect(area?.areaPath.match(/Z/g)).toHaveLength(2);
		expect(g.tooltip(2)?.items).toEqual([]);
		expect(g.activeDots(2)).toEqual([]);
		expect(g.tooltip(4)?.items[0]?.value).toBe(40);
	});

	it("draws the cursor as a full-height line with dots on the active values", () => {
		const g = geometry(rising);
		expect(g.cursor(1)).toEqual({
			type: "line",
			x1: 298,
			y1: 8,
			x2: 298,
			y2: 208,
		});
		expect(g.activeDots(1)).toEqual([
			{ key: "calls", cx: 298, cy: 108, r: 3, color: "var(--color-calls)" },
		]);
		expect(g.bars).toEqual([]);
	});

	it("marks a single datum with a dot, since it draws no line", () => {
		const lone = geometry([{ date: "Mar 1", calls: 100 }]);
		expect(lone.areas[0]?.dots).toEqual([
			{ key: "calls", cx: 298, cy: 8, r: 3, color: "var(--color-calls)" },
		]);
		expect(geometry(rising).areas[0]?.dots).toEqual([]);
	});
});

describe("bar mode", () => {
	const bars = (data: UsageChartDatum[], series: UsageChartSeries[] = calls) =>
		computeUsageChartGeometry({ data, series, type: "bar", ...size });

	it("caps bars at the max bar size, centred in their band, and leaves zero values out", () => {
		const g = bars(rising);
		expect(g.bandwidth).toBeCloseTo(500 / 3);
		expect(g.categoryX[0]).toBeCloseTo(48 + 500 / 6);
		const rects = g.bars[0]?.bars ?? [];
		expect(rects.map((r) => r.index)).toEqual([1, 2]);
		expect(rects[0]?.width).toBe(64);
		expect(rects[0]?.x).toBeCloseTo(48 + 500 / 3 + 50 / 3 + (133 - 64) / 2);
		expect(rects[0]?.y).toBe(108);
		expect(rects[0]?.height).toBe(100);
		expect(g.areas).toEqual([]);
	});

	it("fills 80% of a band narrower than the max bar size", () => {
		const data = Array.from({ length: 10 }, (_, i) => ({
			date: `D${i}`,
			calls: i + 1,
		}));
		const rect = bars(data).bars[0]?.bars[0];
		expect(rect?.width).toBe(40);
		expect(rect?.x).toBeCloseTo(48 + 5);
	});

	it("stacks series and rounds only the top segment", () => {
		const g = bars(
			[{ date: "Mar 1", api: 10, storage: 30 }],
			[
				{ key: "api", label: "API" },
				{ key: "storage", label: "Storage", color: "#123456" },
			],
		);
		expect(g.domain).toEqual([0, 40]);
		const [api, storage] = g.bars;
		expect(api?.bars[0]).toMatchObject({
			y: 158,
			height: 50,
			radius: [0, 0, 0, 0],
		});
		expect(storage?.bars[0]).toMatchObject({
			y: 8,
			height: 150,
			radius: [3, 3, 0, 0],
		});
		expect(storage?.bars[0]?.path).toContain("A 3,3");
		expect(storage?.series.color).toBe("#123456");
	});

	it("covers the whole band with the cursor", () => {
		const g = bars(rising);
		const cursor = g.cursor(0);
		expect(cursor?.type).toBe("rect");
		if (cursor?.type !== "rect") return;
		expect(cursor.x).toBeCloseTo(48);
		expect(cursor.width).toBeCloseTo(500 / 3);
		expect(cursor.y).toBe(8.5);
		expect(cursor.height).toBe(199);
	});

	it("takes the band under the pointer", () => {
		const g = bars(rising);
		expect(g.indexAt(48 + 166, 100)).toBe(0);
		expect(g.indexAt(48 + 167, 100)).toBe(1);
		expect(g.indexAt(547, 100)).toBe(2);
	});
});

describe("edge cases", () => {
	it("returns an empty geometry without data", () => {
		const g = geometry([]);
		expect(g.empty).toBe(true);
		expect(g.xTicks).toEqual([]);
		expect(g.yTicks).toEqual([]);
		expect(g.gridLines).toEqual([]);
		expect(g.areas).toEqual([]);
		expect(g.indexAt(100, 100)).toBeNull();
		expect(g.tooltip(0)).toBeNull();
		expect(g.cursor(0)).toBeNull();
	});

	it("returns an empty geometry when the surface has no room for a plot", () => {
		const g = geometry(rising, { width: 40, height: 20 });
		expect(g.empty).toBe(true);
		expect(g.plot.width).toBe(0);
		expect(g.plot.height).toBe(0);
	});

	it("gives all-zero data a 0 to 4 scale with the line on the baseline", () => {
		const g = geometry([
			{ date: "a", calls: 0 },
			{ date: "b", calls: 0 },
		]);
		expect(g.domain).toEqual([0, 4]);
		expect(g.yTicks.map((t) => t.value)).toEqual([0, 1, 2, 3, 4]);
		expect(g.areas[0]?.linePath).toBe("M48,208L548,208");
		expect(
			computeUsageChartGeometry({
				data: [{ date: "a", calls: 0 }],
				series: calls,
				type: "bar",
				...size,
			}).bars[0]?.bars,
		).toEqual([]);
	});

	it("treats negative usage as zero", () => {
		const g = geometry([
			{ date: "a", calls: -50 },
			{ date: "b", calls: 100 },
		]);
		expect(g.domain[0]).toBe(0);
		expect(g.areas[0]?.points[0]).toEqual({ x: 48, y: 208, value: 0 });
		expect(g.tooltip(0)?.items[0]?.value).toBe(0);
	});

	it("scales very large values without losing the top tick", () => {
		const g = geometry([
			{ date: "a", calls: 3.2e12 },
			{ date: "b", calls: 9.9e12 },
		]);
		expect(g.domain).toEqual([0, 1e13]);
		expect(g.yTicks.map((t) => t.value)).toEqual([
			0, 2.5e12, 5e12, 7.5e12, 1e13,
		]);
		expect(g.areas[0]?.points[1]?.y).toBeCloseTo(8 + 200 * 0.01);
	});

	it("rejects pointers outside the plot", () => {
		const g = geometry(rising);
		expect(g.indexAt(47, 100)).toBeNull();
		expect(g.indexAt(549, 100)).toBeNull();
		expect(g.indexAt(100, 7)).toBeNull();
		expect(g.indexAt(100, 209)).toBeNull();
		expect(g.indexAt(173, 100)).toBe(0);
		expect(g.indexAt(174, 100)).toBe(1);
	});

	it("ignores out-of-range indexes", () => {
		const g = geometry(rising);
		expect(g.tooltip(3)).toBeNull();
		expect(g.tooltip(-1)).toBeNull();
		expect(g.tooltip(0.5)).toBeNull();
		expect(g.activeDots(9)).toEqual([]);
	});
});

describe("tooltip", () => {
	it("lists every series in order with formatted values", () => {
		const g = computeUsageChartGeometry({
			data: [{ date: "Mar 1", api: 1200, storage: 3 }],
			series: [
				{ key: "api", label: "API" },
				{ key: "storage", label: "Storage" },
			],
			formatValue: (v) => `${v}!`,
			...size,
		});
		expect(g.tooltip(0)).toEqual({
			index: 0,
			label: "Mar 1",
			x: 298,
			items: [
				{
					key: "api",
					name: "API",
					color: "var(--color-api)",
					value: 1200,
					formattedValue: "1200!",
				},
				{
					key: "storage",
					name: "Storage",
					color: "var(--color-storage)",
					value: 3,
					formattedValue: "3!",
				},
			],
		});
	});
});

describe("tooltipPosition", () => {
	const bounds = { x: 48, y: 8, width: 500, height: 200 };
	const box = { width: 120, height: 60 };

	it("sits below and right of the anchor", () => {
		expect(
			tooltipPosition({ anchor: { x: 100, y: 50 }, size: box, bounds }),
		).toEqual({
			x: 110,
			y: 60,
		});
	});

	it("flips left and up near the far edges", () => {
		expect(
			tooltipPosition({ anchor: { x: 500, y: 190 }, size: box, bounds }),
		).toEqual({
			x: 370,
			y: 120,
		});
	});

	it("never leaves the near edges", () => {
		expect(
			tooltipPosition({
				anchor: { x: 60, y: 20 },
				size: { width: 600, height: 300 },
				bounds,
			}),
		).toEqual({ x: 48, y: 8 });
	});
});
