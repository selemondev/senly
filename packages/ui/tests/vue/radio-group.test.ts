import {
	RadioGroup as ReactRadioGroup,
	RadioGroupItem as ReactRadioGroupItem,
} from "@senly/ui/react/radio-group";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { RadioGroup, RadioGroupItem } from "../../src/vue/radio-group";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("RadioGroup", () => {
	it("matches the React DOM", async () => {
		const react = await renderReact(
			createElement(
				ReactRadioGroup,
				{ defaultValue: "a" },
				createElement(ReactRadioGroupItem, { value: "a" }),
				createElement(ReactRadioGroupItem, { value: "b", disabled: true }),
			),
		);
		const vue = await renderVue(() =>
			h(RadioGroup, { defaultValue: "a" }, () => [
				h(RadioGroupItem, { value: "a" }),
				h(RadioGroupItem, { value: "b", disabled: true }),
			]),
		);
		const except = {
			"radio-group": ["aria-orientation", "aria-required", "tabindex"],
			"radio-group-item": ["tabindex", "disabled"],
		};
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
	});

	it("selects with click and Space", async () => {
		const wrapper = mount(RadioGroup, {
			slots: {
				default: () => [
					h(RadioGroupItem, { value: "a" }),
					h(RadioGroupItem, { value: "b" }),
				],
			},
			attachTo: document.body,
		});
		const items = wrapper.findAll('[data-slot="radio-group-item"]');
		await items[1]?.trigger("click");
		expect(items[1]?.attributes()).toMatchObject({
			"aria-checked": "true",
			"data-checked": "",
		});
		await items[0]?.trigger("keydown", { key: " " });
		expect(wrapper.emitted("update:modelValue")).toEqual([["b"], ["a"]]);
		expect(items[0]?.find(".senly-radio__indicator").exists()).toBe(true);
		wrapper.unmount();
	});

	it("selects exactly once from a for label and from the radio inside a label", async () => {
		const host = await renderVue(() =>
			h(RadioGroup, { name: "plan" }, () => [
				h("label", { "data-testid": "wrap" }, [
					h(RadioGroupItem, { value: "a" }),
					"A",
				]),
				h("label", { for: "plan-b", "data-testid": "for" }, "B"),
				h(RadioGroupItem, { id: "plan-b", value: "b" }),
			]),
		);
		const items = Array.from(
			host.querySelectorAll('[data-slot="radio-group-item"]'),
		);
		const click = async (target: Element | null | undefined) => {
			target?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			await flushPromises();
		};

		await click(host.querySelector('[data-testid="for"]'));
		expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual([
			"false",
			"true",
		]);
		await click(items[0]);
		expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual([
			"true",
			"false",
		]);
		await click(host.querySelector('[data-testid="wrap"]'));
		expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual([
			"true",
			"false",
		]);
	});
});
