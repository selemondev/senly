import * as React from "@senly/ui/react/chart";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import ChartLegendContent from "../../src/svelte/components/chart-legend-content.svelte";
import ChartLegendFixture from "./fixtures/chart-legend-fixture.svelte";
import { cleanupReact, renderReact } from "./layout-contract.js";

afterEach(cleanupReact);

const payload = [
	{ value: "Calls", color: "red", dataKey: "calls" },
	{ value: "Bytes", color: "blue", dataKey: "bytes" },
];

describe("ChartLegendContent", () => {
	it("renders the same markup as React", async () => {
		const react = await renderReact(
			h(React.ChartLegendContent, { payload, className: "consumer-class" }),
		);
		const { container } = render(ChartLegendContent, {
			payload,
			class: "consumer-class",
		});
		await tick();

		expect(container.innerHTML.replace(/<!---->/g, "")).toBe(react.innerHTML);
	});

	it("renders nothing without items", () => {
		const { container } = render(ChartLegendContent, { payload: [] });

		expect(container.querySelector(".senly-chart__legend")).toBeNull();
	});
});

describe("ChartLegend", () => {
	it("pins the legend to the chosen edge of the chart", () => {
		const { container, unmount } = render(ChartLegendFixture);
		const bottom = container.querySelector<HTMLElement>(
			'[data-slot="chart-legend"]',
		);
		expect(bottom?.style.bottom).toBe("0px");
		expect(bottom?.style.top).toBe("");
		expect(bottom?.querySelectorAll(".senly-chart__legend-item")).toHaveLength(
			2,
		);
		unmount();

		const top = render(ChartLegendFixture, {
			verticalAlign: "top",
		}).container.querySelector<HTMLElement>('[data-slot="chart-legend"]');
		expect(top?.style.top).toBe("0px");
	});
});
