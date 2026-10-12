import { Badge as ReactBadge } from "@senly/ui/badge";
import { Button as ReactButton } from "@senly/ui/button";
import { ChartTooltipContent as ReactChartTooltipContent } from "@senly/ui/chart";
import { Input as ReactInput } from "@senly/ui/input";
import {
	Select as ReactSelect,
	SelectContent as ReactSelectContent,
	SelectGroup as ReactSelectGroup,
	SelectItem as ReactSelectItem,
	SelectLabel as ReactSelectLabel,
	SelectSeparator as ReactSelectSeparator,
	SelectTrigger as ReactSelectTrigger,
	SelectValue as ReactSelectValue,
} from "@senly/ui/select";
import { Switch as ReactSwitch } from "@senly/ui/switch";
import {
	ToggleGroup as ReactToggleGroup,
	ToggleGroupItem as ReactToggleGroupItem,
} from "@senly/ui/toggle-group";
import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { VNode } from "vue";
import { h } from "vue";

import {
	Badge,
	Button,
	ChartTooltipContent,
	Input,
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
	Switch,
	ToggleGroup,
	ToggleGroupItem,
} from "../src";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Attributes @senly/ui's CSS or assistive technology reads; ids, inline styles and
// library-private attributes (data-state, data-reka-*, data-base-ui-*) are not contracts.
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
		// Base UI renders a focusable <span role="switch">; reka-ui renders a native <button>,
		// so focusability and disabling come from the element instead of these attributes.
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
		// reka-ui's roving focus makes the group the tab stop and forwards focus to the
		// pressed item; Base UI puts tabindex="0" on the item itself. Keyboard order is the same.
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
			// Base UI adds a redundant tabindex="0" to the native <button> trigger.
			"select-trigger": ["tabindex"],
			// reka-ui moves DOM focus onto the highlighted option instead of roving tabindex.
			"select-item": ["tabindex"],
			// Base UI hides it with role="presentation", reka-ui with aria-hidden.
			"select-separator": ["aria-hidden"],
		};
		const reactClosed = snapshot(document.body, except);
		await act(async () =>
			react.querySelector<HTMLElement>("[data-slot=select-trigger]")?.click(),
		);
		// reka-ui owns its positioner wrapper and copies the popup's z-index onto it, so
		// the positioner class sits on the popup instead of a separate element.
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
