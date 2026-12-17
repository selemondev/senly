import { NumberField as ReactNumberField } from "@senly/ui/react/number-field";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { NumberField } from "../../src/vue/number-field";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("NumberField", () => {
	it("matches the React DOM", async () => {
		const react = await renderReact(
			createElement(ReactNumberField, { defaultValue: 5, placeholder: "Qty" }),
		);
		const vue = await renderVue(() =>
			h(NumberField, { defaultValue: 5, placeholder: "Qty" }),
		);
		const except = {
			"number-field": ["role"],
			"number-field-input": ["role", "type", "tabindex"],
			"senly-number-field__button": ["aria-disabled"],
		};
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
	});

	it("steps with arrow keys and disables the button at a bound", async () => {
		const wrapper = mount(NumberField, {
			props: { defaultValue: 5, max: 6 },
			attachTo: document.body,
		});
		const [decrease, increase] = wrapper.findAll(".senly-number-field__button");
		const input = wrapper.get("input");
		await input.trigger("keydown", { key: "ArrowUp" });
		expect(input.element.value).toBe("6");
		expect(increase?.attributes()).toHaveProperty("disabled");
		await input.trigger("keydown", { key: "ArrowDown" });
		expect(input.element.value).toBe("5");
		expect(decrease?.attributes()).not.toHaveProperty("disabled");
		expect(wrapper.emitted("update:modelValue")).toEqual([[6], [5]]);
		wrapper.unmount();
	});

	it("keeps typed steps unsnapped, ignores the wheel, and applies format", async () => {
		const wrapper = mount(NumberField, {
			props: { defaultValue: 5, step: 2, format: { minimumFractionDigits: 2 } },
			attachTo: document.body,
		});
		const input = wrapper.get("input");
		expect(input.element.value).toBe("5.00");
		await input.trigger("focus");
		await input.trigger("wheel", { deltaY: -100 });
		expect(input.element.value).toBe("5.00");
		await input.trigger("keydown", { key: "ArrowUp" });
		expect(input.element.value).toBe("7.00");
		wrapper.unmount();
	});
});
