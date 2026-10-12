import {
	computeUsageChartGeometry,
	type UsageChartDatum,
	type UsageChartRange,
	type UsageChartSeries,
} from "@senly/billing-core/chart";
import { UsageChart as ReactUsageChart } from "@senly/react";
import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { tick } from "svelte";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import UsageChart from "../../src/components/usage/UsageChart.svelte";
import { domTree, renderReact, renderSvelte } from "./parity";
import UsageChartFixture from "./usage-chart-fixture.svelte";

const WIDTH = 480;
const HEIGHT = 208;

// happy-dom has no layout. Both charts get the same measured plot size (recharts'
// ResponsiveContainer reads it from a ResizeObserver and its wrapper's rect, Svelte's
// bind:clientWidth from a ResizeObserver and clientWidth), and reduced motion so recharts
// renders its final frame.
class SizedResizeObserver implements ResizeObserver {
	constructor(private callback: ResizeObserverCallback) {}
	observe(target: Element) {
		const box = [{ inlineSize: WIDTH, blockSize: HEIGHT }];
		const entry: ResizeObserverEntry = {
			target,
			contentRect: DOMRectReadOnly.fromRect({ width: WIDTH, height: HEIGHT }),
			borderBoxSize: box,
			contentBoxSize: box,
			devicePixelContentBoxSize: box,
		};
		this.callback([entry], this);
	}
	unobserve() {}
	disconnect() {}
}

const SIZE_PROPERTIES = {
	clientWidth: WIDTH,
	offsetWidth: WIDTH,
	clientHeight: HEIGHT,
	offsetHeight: HEIGHT,
};
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const originalGetContext = HTMLCanvasElement.prototype.getContext;
let reducedMotion = true;

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", SizedResizeObserver);
	for (const [name, value] of Object.entries(SIZE_PROPERTIES)) {
		Object.defineProperty(HTMLElement.prototype, name, {
			configurable: true,
			get: () => value,
		});
	}
	HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
		return this.matches(".recharts-responsive-container, .recharts-wrapper")
			? DOMRect.fromRect({ width: WIDTH, height: HEIGHT })
			: originalRect.call(this);
	};
	vi.stubGlobal("matchMedia", (query: string) =>
		Object.assign(new EventTarget(), {
			matches: query.includes("reduce") && reducedMotion,
			media: query,
			onchange: null,
		}),
	);
	// Recharts measures tick labels through the DOM, which happy-dom sizes at 0; give the Svelte
	// canvas measurer the same 0 so both drop and pull in labels identically.
	Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
		configurable: true,
		value: () => ({ font: "", measureText: () => ({ width: 0 }) }),
	});
});

afterAll(() => {
	vi.unstubAllGlobals();
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
		configurable: true,
		value: originalGetContext,
	});
	for (const name of Object.keys(SIZE_PROPERTIES)) {
		Reflect.deleteProperty(HTMLElement.prototype, name);
	}
});

const data = [
	{ date: "Mon", calls: 10, errors: 2 },
	{ date: "Tue", calls: 30, errors: 1 },
	{ date: "Wed", calls: 20, errors: 4 },
];
const series = [
	{ key: "calls", label: "Calls" },
	{ key: "errors", label: "Errors", color: "tomato" },
];
const ranges = [
	{ value: "7d", label: "7 days" },
	{ value: "30d", label: "30 days" },
];

// Outside the plot the markup must match exactly. Inside the chart container recharts adds its
// own wrappers (responsive container, zIndex layers, clip paths), so the SVG is compared below by
// the elements the shared CSS and assistive technology read.
const SHELL = {
	ignoreSelectors: [
		"number-flow-react",
		"number-flow-svelte",
		"[data-slot='chart'] > *",
	],
	// bits-ui's toggle group adds its own ids, item orientation and values; Base UI adds
	// aria-disabled="false" to enabled items. None of them change semantics or styling.
	ignoreAttributesOn: {
		"[data-slot='toggle-group']": ["id"],
		"[data-slot='toggle-group-item']": [
			"id",
			"data-value",
			"data-orientation",
			"aria-disabled",
		],
	},
};

function plotSnapshot(host: HTMLElement) {
	const attributes = (selector: string, names: string[]) =>
		Array.from(host.querySelectorAll(selector), (element) =>
			Object.fromEntries([
				["text", element.textContent],
				// Recharts wraps long path data with line breaks; SVG parses ", " and "," the same.
				...names.map((name) => [
					name,
					element
						.getAttribute(name)
						?.replace(/\s+/g, " ")
						.replaceAll(", ", ",") ?? null,
				]),
			]),
		);
	const gridLines = attributes(".recharts-cartesian-grid-horizontal line", [
		"x1",
		"y1",
		"x2",
		"y2",
		"stroke-dasharray",
		"fill",
	]).sort((a, b) => Number(a.y1) - Number(b.y1));
	const snapshot = {
		surface: attributes("svg.recharts-surface", [
			"role",
			"tabindex",
			"width",
			"height",
			"viewBox",
		]),
		wrapper: attributes(".recharts-wrapper", ["class"]),
		gridLines,
		gradients: Array.from(
			host.querySelectorAll("linearGradient"),
			(gradient) => ({
				id: gradient.id,
				stops: Array.from(gradient.querySelectorAll("stop"), (stop) => [
					stop.getAttribute("offset"),
					stop.getAttribute("style"),
				]),
			}),
		),
		areas: attributes(".recharts-area path", [
			"class",
			"name",
			"d",
			"fill",
			"fill-opacity",
			"stroke",
			"stroke-width",
		]),
		bars: attributes(".recharts-bar-rectangle path", [
			"class",
			"name",
			"d",
			"fill",
		]),
		dots: attributes(".recharts-area-dot", ["class", "cx", "cy", "r", "fill"]),
		ticks: attributes(".recharts-cartesian-axis-tick-value", [
			"class",
			"x",
			"y",
			"text-anchor",
			"font-size",
			"fill",
			"stroke",
		]),
		tspans: attributes(".recharts-cartesian-axis-tick-value tspan", [
			"x",
			"dy",
		]),
	};
	// Gradient ids embed each framework's generated instance id.
	return JSON.parse(
		JSON.stringify(snapshot).replace(
			/senly-usage-[^"#)]*?-(calls|errors)/g,
			"senly-usage-ID-$1",
		),
	);
}

type SharedProps = {
	title: string;
	description?: string;
	data: UsageChartDatum[];
	series: UsageChartSeries[];
	type?: "area" | "bar";
	total?: string | number;
	totalLabel?: string;
	ranges?: UsageChartRange[];
	defaultRange?: string;
	rangeLabel?: string;
	formatValue?: (value: number) => string;
	emptyLabel?: string;
	className?: string;
};
type Case = [string, SharedProps];

const cases: Case[] = [
	[
		"area with ranges, total and legend",
		{
			title: "API calls",
			description: "Last 7 days",
			data,
			series,
			ranges,
			total: 1234,
		},
	],
	[
		"stacked bars",
		{
			title: "API calls",
			type: "bar",
			data,
			series,
			totalLabel: "Sum",
			total: 60,
		},
	],
	[
		"single series with a formatter and a text total",
		{
			title: "Calls",
			data,
			series: [{ key: "calls", label: "Calls" }],
			total: "1.2k",
			formatValue: (value) => `${value}/s`,
			rangeLabel: "Window",
			ranges,
			defaultRange: "30d",
		},
	],
	[
		"empty",
		{
			title: "API calls",
			data: [],
			series,
			emptyLabel: "Nothing",
			className: "extra",
		},
	],
	[
		"single day as an area",
		{ title: "API calls", data: data.slice(0, 1), series },
	],
	[
		"single day as a bar",
		{ title: "API calls", type: "bar", data: data.slice(0, 1), series },
	],
];

describe("UsageChart parity", () => {
	it.each(cases)("%s", async (_, props) => {
		const react = await renderReact(createElement(ReactUsageChart, props));
		const { className, ...rest } = props;
		const svelte = await renderSvelte(UsageChart, {
			...rest,
			class: className,
		});

		expect(domTree(svelte, SHELL)).toEqual(domTree(react, SHELL));
		expect(svelte.querySelectorAll(".senly-usage-chart__swatch")).toHaveLength(
			react.querySelectorAll(".senly-usage-chart__swatch").length,
		);
		for (const [index, swatch] of Array.from(
			react.querySelectorAll<HTMLElement>(".senly-usage-chart__swatch"),
		).entries()) {
			expect(
				svelte.querySelectorAll<HTMLElement>(".senly-usage-chart__swatch")[
					index
				]?.style.background,
			).toBe(swatch.style.background);
		}
		const container = (host: HTMLElement) =>
			host.querySelector<HTMLElement>("[data-slot='chart']")?.style.cssText;
		expect(container(svelte)).toBe(container(react));
		expect(plotSnapshot(svelte)).toEqual(plotSnapshot(react));
	});
});

describe("UsageChart behaviour", () => {
	it("moves the pressed range and reports it once", async () => {
		const onRangeChange = vi.fn();
		await renderSvelte(UsageChart, {
			title: "Calls",
			data,
			series,
			ranges,
			onRangeChange,
		});
		const week = screen.getByRole("button", { name: "7 days" });
		const month = screen.getByRole("button", { name: "30 days" });

		expect(week.getAttribute("aria-pressed")).toBe("true");
		await userEvent.click(month);
		expect(onRangeChange).toHaveBeenCalledExactlyOnceWith("30d");
		expect(month.getAttribute("aria-pressed")).toBe("true");
		expect(week.getAttribute("aria-pressed")).toBe("false");

		await userEvent.click(month);
		expect(onRangeChange).toHaveBeenCalledTimes(1);
		expect(month.getAttribute("aria-pressed")).toBe("true");
	});

	it("writes the picked range back through bind:range and follows the parent", async () => {
		const onRangeChange = vi.fn();
		await renderSvelte(UsageChartFixture, { onRangeChange });
		const week = screen.getByRole("button", { name: "7 days" });
		const month = screen.getByRole("button", { name: "30 days" });

		expect(month.getAttribute("aria-pressed")).toBe("true");
		await userEvent.click(week);
		expect(screen.getByTestId("bound-range").textContent).toBe("7d");
		expect(onRangeChange).toHaveBeenCalledExactlyOnceWith("7d");

		await userEvent.click(month);
		expect(screen.getByTestId("bound-range").textContent).toBe("30d");
		await userEvent.click(
			screen.getByRole("button", { name: "Reset to week" }),
		);
		expect(week.getAttribute("aria-pressed")).toBe("true");
		expect(onRangeChange).toHaveBeenCalledTimes(2);
	});

	it("shows the tooltip, cursor and active dots for the hovered day", async () => {
		const host = await renderSvelte(UsageChart, {
			title: "Calls",
			data,
			series,
		});
		const surface = host.querySelector("svg.recharts-surface");
		if (!surface) throw new Error("no chart surface");

		await fireEvent.pointerMove(surface, { clientX: 260, clientY: 100 });
		const tooltip = host.querySelector(".senly-chart__tooltip");
		expect(
			tooltip?.querySelector(".senly-chart__tooltip-label")?.textContent,
		).toBe("Tue");
		expect(
			Array.from(
				tooltip?.querySelectorAll(".senly-chart__tooltip-item") ?? [],
				(item) =>
					Array.from(
						item.querySelectorAll("span"),
						(span) => span.textContent,
					).join("|"),
			),
		).toEqual(["|Calls|30", "|Errors|1"]);
		expect(
			host.querySelector(".recharts-tooltip-cursor")?.getAttribute("d"),
		).toBe("M264,8L264,178");
		expect(host.querySelectorAll(".recharts-active-dot circle")).toHaveLength(
			2,
		);
		// Recharts paints the line cursor and active dots over the areas and under the axes.
		const order = Array.from(
			surface.children,
			(node) => node.getAttribute("class") ?? "",
		);
		const at = (name: string) => order.map((cls) => cls.includes(name));
		expect(at("recharts-tooltip-cursor").indexOf(true)).toBeGreaterThan(
			at("recharts-area").lastIndexOf(true),
		);
		expect(at("recharts-active-dot").lastIndexOf(true)).toBeLessThan(
			at("recharts-xAxis").indexOf(true),
		);
		const wrapper = host.querySelector<HTMLElement>(
			".recharts-tooltip-wrapper",
		);
		expect(wrapper?.style.visibility).toBe("visible");
		// The stubbed ResizeObserver sizes the tooltip as large as the chart, so it flips to the left and top.
		expect(wrapper?.className).toBe(
			"recharts-tooltip-wrapper recharts-tooltip-wrapper-left recharts-tooltip-wrapper-top",
		);

		await fireEvent.pointerLeave(surface);
		expect(host.querySelector(".senly-chart__tooltip")).toBeNull();
		expect(host.querySelector(".recharts-tooltip-cursor")).toBeNull();
		expect(wrapper?.style.visibility).toBe("hidden");
		expect(wrapper?.className).toBe("recharts-tooltip-wrapper");
	});

	it("walks the days with the keyboard like recharts' accessibility layer", async () => {
		const host = await renderSvelte(UsageChart, {
			title: "Calls",
			type: "bar",
			data,
			series,
		});
		const surface = host.querySelector<SVGSVGElement>("svg.recharts-surface");
		if (!surface) throw new Error("no chart surface");
		const label = () =>
			host.querySelector(".senly-chart__tooltip-label")?.textContent ?? null;

		surface.focus();
		await tick();
		expect(label()).toBe("Mon");
		await fireEvent.keyDown(surface, { key: "ArrowRight" });
		await fireEvent.keyDown(surface, { key: "ArrowRight" });
		await fireEvent.keyDown(surface, { key: "ArrowRight" });
		expect(label()).toBe("Wed");
		const cursor = host.querySelector(".recharts-tooltip-cursor");
		expect(cursor?.getAttribute("class")).toBe(
			"recharts-rectangle recharts-tooltip-cursor",
		);
		// Recharts rounds its Rectangle path to four decimals.
		expect(cursor?.getAttribute("d")).toMatch(
			/^M [\d.]+,[\d.]+ h [\d.]+ v [\d.]+ h -[\d.]+ Z$/,
		);
		expect(cursor?.getAttribute("d")).not.toMatch(/\.\d{5,}/);
		await fireEvent.keyDown(surface, { key: "ArrowLeft" });
		expect(label()).toBe("Tue");
		await fireEvent.keyDown(surface, { key: "Enter" });
		expect(label()).toBeNull();
		// Enter toggles the tooltip but keeps the day, like recharts.
		await fireEvent.keyDown(surface, { key: "Enter" });
		expect(label()).toBe("Tue");
		await fireEvent.keyDown(surface, { key: "Home" });
		expect(label()).toBe("Tue");

		surface.blur();
		await tick();
		expect(label()).toBeNull();
		// Refocusing does not reopen the tooltip; the next arrow resumes from the kept day.
		surface.focus();
		await tick();
		expect(label()).toBeNull();
		await fireEvent.keyDown(surface, { key: "ArrowRight" });
		expect(label()).toBe("Wed");
		// Hovering a day takes over from the keyboard; leaving the chart then hides the tooltip.
		await fireEvent.pointerMove(surface, { clientX: 260, clientY: 100 });
		await fireEvent.pointerLeave(surface);
		expect(label()).toBeNull();
	});

	it("does not open the keyboard tooltip when a click focuses the chart", async () => {
		const host = await renderSvelte(UsageChart, {
			title: "Calls",
			type: "bar",
			data,
			series,
		});
		const surface = host.querySelector<SVGSVGElement>("svg.recharts-surface");
		if (!surface) throw new Error("no chart surface");
		const label = () =>
			host.querySelector(".senly-chart__tooltip-label")?.textContent ?? null;

		await fireEvent.pointerDown(surface);
		surface.focus();
		await fireEvent.pointerUp(surface);
		await tick();
		expect(label()).toBeNull();
		// The click still seeds the keyboard index, so the first arrow moves to the second day.
		await fireEvent.keyDown(surface, { key: "ArrowRight" });
		expect(label()).toBe("Tue");
	});

	it("animates entry and data changes like recharts, then settles on the final paths", async () => {
		reducedMotion = false;
		vi.useFakeTimers({
			toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
		});
		try {
			const host = document.createElement("div");
			document.body.append(host);
			const { rerender } = render(UsageChart, {
				target: host,
				props: { title: "Calls", data, series },
			});
			await tick();
			const reveal = () =>
				Array.from(
					host.querySelectorAll(".recharts-area clipPath rect"),
					(rect) => Number(rect.getAttribute("width")),
				);
			const curves = () =>
				Array.from(host.querySelectorAll(".recharts-area-curve"), (path) =>
					path.getAttribute("d"),
				);

			expect(reveal()).toEqual([0, 0]);
			expect(
				host.querySelectorAll(".recharts-area > g[clip-path]"),
			).toHaveLength(2);
			await vi.advanceTimersByTimeAsync(750);
			const [halfway] = reveal();
			expect(halfway).toBeGreaterThan(0);
			expect(halfway).toBeLessThan(432);
			await vi.advanceTimersByTimeAsync(800);
			expect(host.querySelector("clipPath")).toBeNull();
			const settled = curves();

			const next = data.map((datum) => ({ ...datum, calls: 5 }));
			await rerender({ title: "Calls", data: next, series });
			await vi.advanceTimersByTimeAsync(700);
			const moving = curves();
			const final = computeUsageChartGeometry({
				data: next,
				series,
				width: WIDTH,
				height: HEIGHT,
			}).areas[0]?.linePath;
			expect(host.querySelector("clipPath")).toBeNull();
			expect(moving[0]).not.toBe(settled[0]);
			expect(moving[0]).not.toBe(final);
			await vi.advanceTimersByTimeAsync(900);
			expect(curves()[0]).toBe(final);
		} finally {
			reducedMotion = true;
			vi.useRealTimers();
		}
	});

	it("grows bars from the axis on entry", async () => {
		reducedMotion = false;
		vi.useFakeTimers({
			toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
		});
		try {
			const host = await renderSvelte(UsageChart, {
				title: "Calls",
				type: "bar",
				data,
				series,
			});
			const firstBar = () =>
				host.querySelector(".recharts-bar-rectangle path")?.getAttribute("d");
			const settled = "M 87.9,124.875 h 64 v 53.125 h -64 Z";

			expect(
				host.querySelectorAll(".recharts-bar-rectangle path"),
			).toHaveLength(0);
			await vi.advanceTimersByTimeAsync(200);
			expect(
				host.querySelectorAll(".recharts-bar-rectangle path"),
			).toHaveLength(6);
			expect(firstBar()).not.toBe(settled);
			await vi.advanceTimersByTimeAsync(300);
			expect(firstBar()).toBe(settled);
		} finally {
			reducedMotion = true;
			vi.useRealTimers();
		}
	});

	it("shows the empty label instead of a chart when there is no data", async () => {
		await renderSvelte(UsageChart, { title: "Calls", data: [], series });

		expect(screen.getByText("No usage in this period")).toBeTruthy();
		expect(screen.queryByRole("img")).toBeNull();
		expect(screen.getByRole("region", { name: "Calls" })).toBeTruthy();
	});
});
