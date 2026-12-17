import { Badge as ReactBadge } from "@senly/ui/react/badge";
import { Button as ReactButton } from "@senly/ui/react/button";
import { ChartTooltipContent as ReactChartTooltipContent } from "@senly/ui/react/chart";
import { Input as ReactInput } from "@senly/ui/react/input";
import {
	Select as ReactSelect,
	SelectContent as ReactSelectContent,
	SelectGroup as ReactSelectGroup,
	SelectItem as ReactSelectItem,
	SelectLabel as ReactSelectLabel,
	SelectSeparator as ReactSelectSeparator,
	SelectTrigger as ReactSelectTrigger,
	SelectValue as ReactSelectValue,
} from "@senly/ui/react/select";
import { Switch as ReactSwitch } from "@senly/ui/react/switch";
import {
	ToggleGroup as ReactToggleGroup,
	ToggleGroupItem as ReactToggleGroupItem,
} from "@senly/ui/react/toggle-group";
import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { VNode } from "vue";
import { h } from "vue";

import { Badge } from "../../src/vue/badge";
import { Button } from "../../src/vue/button";
import { ChartTooltipContent } from "../../src/vue/chart";
import { Input } from "../../src/vue/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
} from "../../src/vue/select";
import { Switch } from "../../src/vue/switch";
import { ToggleGroup, ToggleGroupItem } from "../../src/vue/toggle-group";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CONTRACT = [
	"class",
	"role",
	"type",
	"disabled",
	"tabindex",
	"aria-checked",
	"aria-pressed",
	"aria-expanded",
	"aria-haspopup",
	"aria-selected",
	"aria-disabled",
	"aria-label",
	"aria-hidden",
	"data-slot",
	"data-variant",
	"data-size",
	"data-disabled",
	"data-checked",
	"data-unchecked",
	"data-pressed",
	"data-popup-open",
	"data-selected",
	"data-highlighted",
	"data-orientation",
	"data-open",
];

interface Snapshot {
	key: string;
	attributes: Record<string, string>;
}
type Exceptions = Record<string, string[]>;

function snapshot(scope: ParentNode, except: Exceptions = {}): Snapshot[] {
	const nodes = scope.querySelectorAll<HTMLElement>(
		"[data-slot], [class*='senly-']",
	);
	return Array.from(nodes, (node) => {
		const key = node.dataset.slot ?? node.classList[0] ?? node.tagName;
		const skipped = [...(except[key] ?? []), ...(except["*"] ?? [])];
		const attributes: Record<string, string> = {};
		for (const name of CONTRACT) {
			const value = node.getAttribute(name);
			if (value !== null && !skipped.includes(name)) attributes[name] = value;
		}
		return { key, attributes };
	});
}

async function renderReact(element: ReactElement): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	cleanups.push(() => act(() => root.unmount()));
	return host;
}

async function renderVue(render: () => VNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const wrapper = mount({ render }, { attachTo: host });
	cleanups.push(() => wrapper.unmount());
	await flushPromises();
	return host;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	document.body.innerHTML = "";
});

describe("DOM parity with @senly/ui (Base UI)", () => {
	it.each([
		["disabled", { variant: "outline", size: "sm", disabled: true }],
		[
			"focusable when disabled",
			{ disabled: true, focusableWhenDisabled: true },
		],
		["focusable, enabled", { focusableWhenDisabled: true }],
	] as const)("Button %s", async (_, props) => {
		const react = await renderReact(createElement(ReactButton, props, "Go"));
		const vue = await renderVue(() => h(Button, props, () => "Go"));
		expect(snapshot(vue)).toEqual(snapshot(react));
	});

	it("Badge", async () => {
		const react = await renderReact(
			createElement(ReactBadge, { variant: "destructive" }, "Overdue"),
		);
		const vue = await renderVue(() =>
			h(Badge, { variant: "destructive" }, () => "Overdue"),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
	});

	it("Input", async () => {
		const react = await renderReact(
			createElement(ReactInput, { "aria-label": "Search", disabled: true }),
		);
		const vue = await renderVue(() =>
			h(Input, { "aria-label": "Search", disabled: true }),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
	});

	it.each([
		["checked", { defaultChecked: true }, { defaultValue: true }],
		["unchecked disabled", { disabled: true }, { disabled: true }],
	])("Switch %s", async (_, reactProps, vueProps) => {
		const react = await renderReact(
			createElement(ReactSwitch, { "aria-label": "Alerts", ...reactProps }),
		);
		const vue = await renderVue(() =>
			h(Switch, { "aria-label": "Alerts", ...vueProps }),
		);
		const except = {
			switch: ["type", "tabindex", "disabled", "aria-disabled"],
		};
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
	});

	it("ToggleGroup", async () => {
		const react = await renderReact(
			createElement(
				ReactToggleGroup,
				{ defaultValue: ["day"], "aria-label": "Range" },
				createElement(ReactToggleGroupItem, { value: "day" }, "Day"),
				createElement(ReactToggleGroupItem, { value: "week" }, "Week"),
				createElement(
					ReactToggleGroupItem,
					{ value: "month", disabled: true },
					"Month",
				),
			),
		);
		const vue = await renderVue(() =>
			h(ToggleGroup, { defaultValue: ["day"], "aria-label": "Range" }, () => [
				h(ToggleGroupItem, { value: "day" }, () => "Day"),
				h(ToggleGroupItem, { value: "week" }, () => "Week"),
				h(ToggleGroupItem, { value: "month", disabled: true }, () => "Month"),
			]),
		);
		const except = {
			"toggle-group": ["tabindex"],
			"toggle-group-item": ["tabindex", "data-orientation"],
		};
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
	});

	it("ChartTooltipContent", async () => {
		const props = {
			active: true,
			label: "Jan",
			payload: [{ name: "Calls", value: 3, color: "red", dataKey: "calls" }],
		};
		const react = await renderReact(
			createElement(ReactChartTooltipContent, props),
		);
		const vue = await renderVue(() => h(ChartTooltipContent, props));
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(vue.querySelector(".senly-chart__tooltip")?.outerHTML).toBe(
			react.innerHTML,
		);
	});

	it("Select, closed and open", async () => {
		const react = await renderReact(
			createElement(
				ReactSelect,
				{
					defaultValue: "beta",
					items: [
						{ value: "alpha", label: "Alpha" },
						{ value: "beta", label: "Beta" },
					],
				},
				createElement(
					ReactSelectTrigger,
					{ "aria-label": "Plan" },
					createElement(ReactSelectValue),
				),
				createElement(
					ReactSelectContent,
					null,
					createElement(
						ReactSelectGroup,
						null,
						createElement(ReactSelectLabel, null, "Plans"),
						createElement(ReactSelectItem, { value: "alpha" }, "Alpha"),
						createElement(ReactSelectItem, { value: "beta" }, "Beta"),
					),
					createElement(ReactSelectSeparator),
				),
			),
		);
		const except = {
			"select-trigger": ["tabindex"],
			"select-item": ["tabindex"],
			"select-separator": ["aria-hidden"],
		};
		const reactClosed = snapshot(document.body, except);
		await act(async () =>
			react.querySelector<HTMLElement>("[data-slot=select-trigger]")?.click(),
		);
		const reactOpen = snapshot(document.body, except)
			.filter((entry) => entry.key !== "senly-select__positioner")
			.map((entry) =>
				entry.key === "select-content"
					? {
							...entry,
							attributes: {
								...entry.attributes,
								class: "senly-select senly-select__positioner",
							},
						}
					: entry,
			);
		for (const cleanup of cleanups.splice(0)) cleanup();
		document.body.innerHTML = "";

		const vue = await renderVue(() =>
			h(Select, { defaultValue: "beta" }, () => [
				h(SelectTrigger, { "aria-label": "Plan" }, () => h(SelectValue)),
				h(SelectContent, null, () => [
					h(SelectGroup, null, () => [
						h(SelectLabel, null, () => "Plans"),
						h(SelectItem, { value: "alpha" }, () => "Alpha"),
						h(SelectItem, { value: "beta" }, () => "Beta"),
					]),
					h(SelectSeparator),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(reactClosed);
		vue.querySelector("[data-slot=select-trigger]")?.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
		await flushPromises();
		const frame = Promise.withResolvers<number>();
		requestAnimationFrame(frame.resolve);
		await frame.promise;
		expect(snapshot(document.body, except)).toEqual(reactOpen);
	});
});
