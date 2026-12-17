import {
	ChartLegendContent as ReactChartLegendContent,
	ChartTooltipContent as ReactChartTooltipContent,
} from "@senly/ui/react/chart";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import {
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
} from "../../src/vue/chart";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

const payload = [
	{ dataKey: "a", value: "Alpha", color: "red" },
	{ dataKey: "b", value: "Beta", color: "blue" },
];

describe("Chart", () => {
	it("renders legend content like React", async () => {
		const react = await renderReact(
			createElement(ReactChartLegendContent, { payload }),
		);
		const vue = await renderVue(() => h(ChartLegendContent, { payload }));
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(vue.innerHTML.replace(/<!---->/g, "")).toBe(react.innerHTML);
	});

	it("renders nothing for an empty legend", () => {
		expect(mount(ChartLegend, { props: { payload: [] } }).html()).toBe(
			"<!--v-if-->",
		);
	});

	it("renders tooltip content by default and accepts a custom slot", async () => {
		const tooltip = {
			active: true,
			label: "Jan",
			payload: [{ dataKey: "a", name: "A", value: 3, color: "red" }],
		};
		const react = await renderReact(
			createElement(ReactChartTooltipContent, tooltip),
		);
		const vue = await renderVue(() => h(ChartTooltip, tooltip));
		expect(snapshot(vue)).toEqual(snapshot(react));
		const custom = mount(ChartTooltip, {
			props: tooltip,
			slots: {
				default: ({ label }: { label?: string | number }) =>
					h("p", String(label)),
			},
		});
		expect(custom.html()).toBe("<p>Jan</p>");
	});
});
