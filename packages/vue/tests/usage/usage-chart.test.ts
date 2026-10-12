import { UsageChart as ReactUsageChart } from "@senly/react";
import { mount } from "@vue/test-utils";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, nextTick } from "vue";

import { UsageChart, type UsageChartProps } from "../../src/components/usage";
import { outline, renderReact, renderVue } from "./dom";

const WIDTH = 400;
const HEIGHT = 208;

const data = [
	{ date: "Jun 1", api: 120, web: 30 },
	{ date: "Jun 2", api: 340, web: 80 },
	{ date: "Jun 3", api: 210, web: 50 },
];
const series = [
	{ key: "api", label: "API" },
	{ key: "web", label: "Web" },
];
const ranges = [
	{ value: "7d", label: "7 days" },
	{ value: "30d", label: "30 days" },
];

let reduced = true;

beforeEach(() => {
	reduced = true;
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches: reduced,
		media: query,
		addEventListener() {},
		removeEventListener() {},
	}));
	// happy-dom has no layout; both charts size themselves from their container.
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
		DOMRect.fromRect({ width: WIDTH, height: HEIGHT }),
	);
	for (const key of ["clientWidth", "offsetWidth"] as const) {
		vi.spyOn(HTMLElement.prototype, key, "get").mockReturnValue(WIDTH);
	}
	for (const key of ["clientHeight", "offsetHeight"] as const) {
		vi.spyOn(HTMLElement.prototype, key, "get").mockReturnValue(HEIGHT);
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function settleReact() {
	await act(async () => {
		await Promise.resolve();
	});
}

// Recharts' axis labels depend on its own text measurement, which happy-dom
// cannot do, so the SVG is compared by its drawn drawnPaths, not by the outline.
function withoutPlot(host: HTMLElement) {
	const plot = host.querySelector(".recharts-responsive-container");
	plot?.replaceWith(document.createComment("plot"));
	return host;
}

// reka-ui's roving focus puts the tab stop, dir, focus-outline reset and data-orientation on
// the group and items, where Base UI uses per-item tabindex (VueFoundation's documented
// ToggleGroup difference); as-child also merges the consumer's class before the item's own.
function withoutRovingFocus(host: HTMLElement) {
	for (const node of host.querySelectorAll<HTMLElement>(
		"[data-slot='toggle-group'], [data-slot='toggle-group-item']",
	)) {
		for (const name of [
			"tabindex",
			"dir",
			"style",
			"value",
			"data-active",
			"data-orientation",
		]) {
			if (node.dataset.slot === "toggle-group" && name === "data-orientation") {
				continue;
			}
			node.removeAttribute(name);
		}
		node.className = [...node.classList].sort().join(" ");
	}
	return host;
}

// Recharts' rounded-rect template wraps lines mid-path; compare with that whitespace collapsed.
const drawnPaths = (host: HTMLElement, selector: string) =>
	Array.from(host.querySelectorAll(selector), (node) => [
		node.getAttribute("class"),
		node.getAttribute("d")?.replace(/,\s+/g, ","),
		node.getAttribute("fill")?.replace(/^url\(#senly-usage-.+-/, "url(#ID-"),
		node.getAttribute("stroke"),
		node.getAttribute("fill-opacity"),
	]);

type ChartProps = Omit<UsageChartProps, "total"> & { total?: number | string };

async function render(props: ChartProps) {
	const react = await renderReact(createElement(ReactUsageChart, props));
	await settleReact();
	const vue = await renderVue(() => h(UsageChart, props));
	return { react, vue };
}

describe("UsageChart parity", () => {
	it.each(["area", "bar"] as const)(
		"%s chart with ranges, total and legend",
		async (type) => {
			const { react, vue } = await render({
				title: "API calls",
				description: "Requests per day",
				type,
				data,
				series,
				ranges,
				total: 830,
			});
			const selector =
				type === "area"
					? ".recharts-area-area, .recharts-area-curve"
					: ".recharts-bar-rectangle path";
			expect(drawnPaths(vue, selector)).toEqual(drawnPaths(react, selector));
			for (const name of [
				"recharts-responsive-container",
				"recharts-wrapper",
				"recharts-surface",
				"recharts-tooltip-wrapper",
				"recharts-cartesian-grid",
				"recharts-cartesian-grid-horizontal",
				"recharts-cartesian-axis-tick-value",
				type === "area" ? "recharts-area" : "recharts-bar",
			]) {
				expect(vue.querySelector(`.${name}`), name).not.toBeNull();
				expect(react.querySelector(`.${name}`), name).not.toBeNull();
			}
			const surface = (host: HTMLElement) => {
				const svg = host.querySelector("svg.recharts-surface")!;
				return ["role", "tabindex", "width", "height", "viewBox"].map((name) =>
					svg.getAttribute(name),
				);
			};
			expect(surface(vue)).toEqual(surface(react));
			const gradients = (host: HTMLElement) =>
				Array.from(host.querySelectorAll("linearGradient stop"), (stop) =>
					stop.getAttribute("style"),
				);
			expect(gradients(vue)).toEqual(gradients(react));
			expect(outline(withoutRovingFocus(withoutPlot(vue)))).toBe(
				outline(withoutRovingFocus(withoutPlot(react))),
			);
		},
	);

	it("single series with a custom total and no ranges", async () => {
		const { react, vue } = await render({
			title: "Storage",
			data,
			series: series.slice(0, 1),
			total: "1.2 GB",
			totalLabel: "Stored",
		});
		expect(outline(withoutPlot(vue))).toBe(outline(withoutPlot(react)));
	});

	it.each(["area", "bar"] as const)(
		"%s chart with a single day",
		async (type) => {
			const { react, vue } = await render({
				title: "API calls",
				type,
				data: data.slice(0, 1),
				series,
			});
			const selector =
				".recharts-area-area, .recharts-area-curve, .recharts-bar-rectangle path";
			expect(drawnPaths(vue, selector)).toEqual(drawnPaths(react, selector));
			const dots = (host: HTMLElement) =>
				Array.from(host.querySelectorAll(".recharts-area-dot"), (dot) =>
					["cx", "cy", "r", "fill"].map((name) => dot.getAttribute(name)),
				);
			expect(dots(vue)).toEqual(dots(react));
			expect(dots(vue)).toHaveLength(type === "area" ? 2 : 0);
		},
	);

	it("empty", async () => {
		const { react, vue } = await render({
			title: "API calls",
			data: [],
			series,
			emptyLabel: "Nothing yet",
		});
		expect(outline(vue)).toBe(outline(react));
	});
});

describe("UsageChart behaviour", () => {
	it("switches range uncontrolled and ignores re-pressing the active range", async () => {
		const wrapper = mount(UsageChart, {
			props: { title: "API", data, series, ranges },
		});
		const items = wrapper.findAll(".senly-usage-chart__range");
		await items[1]!.trigger("click");
		expect(wrapper.emitted("range-change")).toEqual([["30d"]]);
		expect(items[1]!.attributes("aria-pressed")).toBe("true");
		await items[1]!.trigger("click");
		expect(wrapper.emitted("range-change")).toEqual([["30d"]]);
		expect(items[1]!.attributes("aria-pressed")).toBe("true");
	});

	it("only notifies when the range is controlled", async () => {
		const wrapper = mount(UsageChart, {
			props: { title: "API", data, series, ranges, range: "7d" },
		});
		const items = wrapper.findAll(".senly-usage-chart__range");
		await items[1]!.trigger("click");
		expect(wrapper.emitted("update:range")).toEqual([["30d"]]);
		expect(wrapper.emitted("range-change")).toEqual([["30d"]]);
		expect(items[0]!.attributes("aria-pressed")).toBe("true");
		expect(items[1]!.attributes("aria-pressed")).toBe("false");
	});

	it("shows the tooltip, cursor and active dots under the pointer", async () => {
		const wrapper = mount(UsageChart, {
			props: {
				title: "API",
				data,
				series,
				formatValue: (v: number) => `${v} req`,
			},
			attachTo: document.body,
		});
		await nextTick();
		const svg = wrapper.get("svg.recharts-surface");
		await svg.trigger("mousemove", { clientX: WIDTH - 1, clientY: 100 });
		const tooltip = wrapper.get(".recharts-tooltip-wrapper");
		expect(tooltip.attributes("style")).toContain("visibility: visible");
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 3");
		expect(
			wrapper.findAll(".senly-chart__tooltip-value").map((node) => node.text()),
		).toEqual(["210 req", "50 req"]);
		expect(wrapper.find(".recharts-tooltip-cursor").exists()).toBe(true);
		expect(wrapper.findAll(".recharts-active-dot")).toHaveLength(2);
		// Recharts paints the line cursor and active dots over the areas and under the axes.
		const order = Array.from(
			svg.element.children,
			(node) => node.getAttribute("class") ?? "",
		);
		const at = (name: string) => order.map((cls) => cls.includes(name));
		expect(at("recharts-tooltip-cursor").indexOf(true)).toBeGreaterThan(
			at("recharts-area").lastIndexOf(true),
		);
		expect(at("recharts-active-dot").lastIndexOf(true)).toBeLessThan(
			at("recharts-xAxis").indexOf(true),
		);

		await svg.trigger("mouseleave");
		expect(tooltip.attributes("style")).toContain("visibility: hidden");
		expect(wrapper.find(".senly-chart__tooltip").exists()).toBe(false);
		expect(wrapper.find(".recharts-tooltip-cursor").exists()).toBe(false);
		wrapper.unmount();
	});

	it("steps through data with the keyboard", async () => {
		const wrapper = mount(UsageChart, {
			props: { title: "API", type: "bar", data, series },
			attachTo: document.body,
		});
		await nextTick();
		const svg = wrapper.get("svg.recharts-surface");
		await svg.trigger("focus");
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 1");
		await svg.trigger("keydown", { key: "ArrowRight" });
		await svg.trigger("keydown", { key: "ArrowRight" });
		await svg.trigger("keydown", { key: "ArrowRight" });
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 3");
		await svg.trigger("keydown", { key: "ArrowLeft" });
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 2");
		expect(wrapper.get(".recharts-tooltip-cursor").classes()).toContain(
			"recharts-rectangle",
		);
		// Enter toggles the tooltip but keeps the day, like recharts.
		await svg.trigger("keydown", { key: "Enter" });
		expect(wrapper.find(".senly-chart__tooltip").exists()).toBe(false);
		await svg.trigger("keydown", { key: "Enter" });
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 2");
		await svg.trigger("blur");
		expect(wrapper.find(".senly-chart__tooltip").exists()).toBe(false);
		// Refocusing does not reopen the tooltip; the next arrow resumes from the kept day.
		await svg.trigger("focus");
		expect(wrapper.find(".senly-chart__tooltip").exists()).toBe(false);
		await svg.trigger("keydown", { key: "ArrowRight" });
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 3");
		// Hovering a day takes over from the keyboard; leaving the chart then hides the tooltip.
		await svg.trigger("mousemove", { clientX: WIDTH - 1, clientY: 100 });
		await svg.trigger("mouseleave");
		expect(wrapper.find(".senly-chart__tooltip").exists()).toBe(false);
		wrapper.unmount();
	});

	it("does not open the keyboard tooltip when a click focuses the chart", async () => {
		const wrapper = mount(UsageChart, {
			props: { title: "API", type: "bar", data, series },
			attachTo: document.body,
		});
		await nextTick();
		const svg = wrapper.get("svg.recharts-surface");
		await svg.trigger("pointerdown");
		await svg.trigger("focus");
		await svg.trigger("pointerup");
		expect(wrapper.find(".senly-chart__tooltip").exists()).toBe(false);
		// The click still seeds the keyboard index, so the first arrow moves to the second day.
		await svg.trigger("keydown", { key: "ArrowRight" });
		expect(wrapper.get(".senly-chart__tooltip-label").text()).toBe("Jun 2");
		wrapper.unmount();
	});

	it("reveals areas left to right over 1500ms", async () => {
		reduced = false;
		vi.useFakeTimers({ toFake: ["requestAnimationFrame", "performance"] });
		const wrapper = mount(UsageChart, {
			props: { title: "API", data, series },
		});
		await nextTick();
		const revealWidth = () =>
			Number(wrapper.get("clipPath rect").attributes("width"));
		expect(revealWidth()).toBe(0);
		vi.advanceTimersByTime(750);
		await nextTick();
		expect(revealWidth()).toBeGreaterThan(0);
		expect(revealWidth()).toBeLessThan(WIDTH);
		vi.advanceTimersByTime(800);
		await nextTick();
		expect(wrapper.find("clipPath").exists()).toBe(false);
		expect(
			wrapper.get(".recharts-area").attributes("clip-path"),
		).toBeUndefined();
	});

	it("grows bars from the baseline over 400ms", async () => {
		reduced = false;
		vi.useFakeTimers({ toFake: ["requestAnimationFrame", "performance"] });
		const wrapper = mount(UsageChart, {
			props: { title: "API", type: "bar", data, series },
		});
		await nextTick();
		const paths = () =>
			wrapper
				.findAll(".recharts-bar-rectangle path")
				.map((p) => p.attributes("d"));
		const start = paths();
		vi.advanceTimersByTime(200);
		await nextTick();
		const middle = paths();
		vi.advanceTimersByTime(250);
		await nextTick();
		const end = paths();
		expect(middle).not.toEqual(end);
		expect(start).not.toEqual(end);
		await wrapper.setProps({ type: "bar" });
		expect(paths()).toEqual(end);
	});

	it("draws the final chart at once with reduced motion", async () => {
		const wrapper = mount(UsageChart, {
			props: { title: "API", data, series },
		});
		await nextTick();
		expect(wrapper.find("clipPath").exists()).toBe(false);
		expect(wrapper.findAll(".recharts-area-curve")).toHaveLength(2);
	});
});
