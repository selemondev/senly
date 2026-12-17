import { describe, expect, it } from "vitest";

import {
	resolveSeries,
	safeKey,
	seriesColorVars,
	usageChartGradientId,
} from "../../src/chart/series";

describe("chart series", () => {
	it("makes keys safe for CSS custom properties and SVG ids", () => {
		expect(safeKey("api.calls/v2 (eu)")).toBe("api_calls_v2__eu_");
		expect(usageChartGradientId(":r1:", "api.calls")).toBe(
			"senly-usage-_r1_-api_calls",
		);
	});

	it("falls back through the palette and reuses the last colour", () => {
		const resolved = resolveSeries([
			{ key: "a", label: "A" },
			{ key: "b", label: "B", color: "red" },
			{ key: "c", label: "C" },
			{ key: "d", label: "D" },
		]);
		expect(resolved.map((s) => s.color)).toEqual([
			"var(--senly-color-brand, #ff5800)",
			"red",
			"var(--senly-color-border-strong, #82828a)",
			"var(--senly-color-border-strong, #82828a)",
		]);
	});

	it("exposes one --color variable per series", () => {
		expect(
			seriesColorVars([{ key: "api.calls", label: "API", color: "#fff" }]),
		).toEqual({
			"--color-api_calls": "#fff",
		});
	});
});
