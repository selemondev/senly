import { flushPromises, mount } from "@vue/test-utils";
import type { AcceptableValue } from "reka-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";

import { Button } from "../../src/vue/button";
import { ChartContainer } from "../../src/vue/chart";
import { Input } from "../../src/vue/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../../src/vue/select";
import { Switch } from "../../src/vue/switch";
import { ToggleGroup, ToggleGroupItem } from "../../src/vue/toggle-group";

afterEach(() => {
	document.body.innerHTML = "";
});

function pointer(type: string, target: Element | null) {
	target?.dispatchEvent(
		new PointerEvent(type, { bubbles: true, button: 0, pointerType: "mouse" }),
	);
}

describe("Button", () => {
	it("swallows activation when a non-native button is disabled", async () => {
		const onClick = vi.fn();
		const wrapper = mount(Button, {
			props: { as: "a", disabled: true },
			attrs: { onClick },
			slots: { default: () => "Docs" },
		});
		await wrapper.trigger("click");
		expect(onClick).not.toHaveBeenCalled();
		expect(wrapper.attributes()).toMatchObject({
			role: "button",
			"aria-disabled": "true",
			tabindex: "-1",
			"data-disabled": "",
		});
	});

	it("keeps a focusable disabled native button tabbable but inert", async () => {
		const onClick = vi.fn();
		const onKeydown = vi.fn();
		const wrapper = mount(Button, {
			props: { disabled: true, focusableWhenDisabled: true },
			attrs: { onClick, onKeydown },
			slots: { default: () => "Save" },
			attachTo: document.body,
		});
		await wrapper.trigger("click");
		await wrapper.trigger("keydown", { key: "Enter" });
		await wrapper.trigger("keydown", { key: "Tab" });
		expect(onClick).not.toHaveBeenCalled();
		expect(onKeydown).toHaveBeenCalledTimes(1);
		expect(wrapper.attributes()).not.toHaveProperty("disabled");
		const button = wrapper.get("button").element;
		button.focus();
		expect(document.activeElement).toBe(button);
	});
});

describe("Switch", () => {
	it("toggles from click and Enter, mirroring state into data attributes", async () => {
		const wrapper = mount(Switch, { attrs: { "aria-label": "Alerts" } });
		const root = wrapper.find("button");
		await root.trigger("click");
		expect(wrapper.emitted("update:modelValue")).toEqual([[true]]);
		expect(root.attributes()).toMatchObject({
			"aria-label": "Alerts",
			"aria-checked": "true",
			"data-checked": "",
		});
		expect(wrapper.find(".senly-switch__thumb").attributes()).toHaveProperty(
			"data-checked",
		);
		await root.trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("update:modelValue")?.[1]).toEqual([false]);
		expect(root.attributes()).toHaveProperty("data-unchecked");
	});
});

describe("ToggleGroup", () => {
	async function renderGroup(multiple: boolean) {
		const value = ref<AcceptableValue[]>(["day"]);
		const wrapper = mount(
			{
				render: () =>
					h(
						ToggleGroup,
						{
							multiple,
							modelValue: value.value,
							"onUpdate:modelValue": (next?: AcceptableValue[]) => {
								value.value = next ?? [];
							},
						},
						() => [
							h(ToggleGroupItem, { value: "day" }, () => "Day"),
							h(ToggleGroupItem, { value: "week" }, () => "Week"),
						],
					),
			},
			{ attachTo: document.body },
		);
		await flushPromises();
		return { value, items: wrapper.findAll("button") };
	}

	it("keeps Base UI's array value in single mode, including deselect", async () => {
		const { value, items } = await renderGroup(false);
		await items[1]?.trigger("click");
		expect(value.value).toEqual(["week"]);
		expect(items[1]?.attributes()).toHaveProperty("data-pressed");
		expect(items[0]?.attributes()).not.toHaveProperty("data-pressed");
		await items[1]?.trigger("click");
		expect(value.value).toEqual([]);
	});

	it("accumulates values in multiple mode", async () => {
		const { value, items } = await renderGroup(true);
		await items[1]?.trigger("click");
		expect(value.value).toEqual(["day", "week"]);
	});

	it("moves focus between items with the arrow keys", async () => {
		const { items } = await renderGroup(false);
		const [day, week] = items;
		day?.element.focus();
		await day?.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement).toBe(week?.element);
	});
});

describe("Select", () => {
	it("opens with Base UI state attributes and commits a pointer selection", async () => {
		const value = ref("beta");
		const wrapper = mount(
			{
				render: () =>
					h(
						Select,
						{
							modelValue: value.value,
							"onUpdate:modelValue": (next: AcceptableValue) => {
								value.value = String(next);
							},
						},
						() => [
							h(SelectTrigger, { "aria-label": "Plan" }, () => h(SelectValue)),
							h(SelectContent, null, () => [
								h(SelectItem, { value: "alpha" }, () => "Alpha"),
								h(SelectItem, { value: "beta" }, () => "Beta"),
							]),
						],
					),
			},
			{ attachTo: document.body },
		);
		const trigger = wrapper.find("[data-slot=select-trigger]");
		pointer("pointerdown", trigger.element);
		await flushPromises();

		const content = document.querySelector("[data-slot=select-content]");
		expect(trigger.attributes()).toHaveProperty("data-popup-open");
		expect(content?.hasAttribute("data-starting-style")).toBe(true);
		const { promise, resolve } = Promise.withResolvers<number>();
		requestAnimationFrame(resolve);
		await promise;
		expect(content?.hasAttribute("data-starting-style")).toBe(false);

		const alpha = document.querySelector("[data-slot=select-item]");
		pointer("pointerdown", alpha);
		pointer("pointerup", alpha);
		await flushPromises();
		expect(value.value).toBe("alpha");
		expect(trigger.attributes()).not.toHaveProperty("data-popup-open");
		expect(trigger.text()).toBe("Alpha");
		expect(document.querySelector("[data-slot=select-content]")).toBeNull();
	});

	it("forwards nonce to the SelectViewport style element", async () => {
		const wrapper = mount(
			{
				render: () =>
					h(Select, { modelValue: "alpha" }, () => [
						h(SelectTrigger, { "aria-label": "Network" }, () => h(SelectValue)),
						h(SelectContent, { nonce: "select-csp-nonce" }, () => [
							h(SelectItem, { value: "alpha" }, () => "Alpha"),
						]),
					]),
			},
			{ attachTo: document.body },
		);
		const trigger = wrapper.find("[data-slot=select-trigger]");
		pointer("pointerdown", trigger.element);
		await flushPromises();

		const style = document.querySelector("[data-slot=select-content] style");
		expect(style?.getAttribute("nonce")).toBe("select-csp-nonce");
	});
});

describe("Input", () => {
	it("binds v-model", async () => {
		const wrapper = mount(Input, { attrs: { "aria-label": "Search" } });
		await wrapper.setValue("invoices");
		expect(wrapper.emitted("update:modelValue")).toEqual([["invoices"]]);
	});
});

describe("ChartContainer", () => {
	it("exposes series colours as --color-* custom properties", () => {
		const wrapper = mount(ChartContainer, {
			props: { config: { calls: { color: "#c94600" }, plain: {} } },
		});
		const style = wrapper.attributes("style") ?? "";
		expect(style).toContain("--color-calls: #c94600");
		expect(style).not.toContain("--color-plain");
	});
});
