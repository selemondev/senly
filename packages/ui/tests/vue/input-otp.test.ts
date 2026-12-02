import { InputOTP as ReactInputOTP } from "@senly/ui/react/input-otp";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { InputOTP } from "../../src/vue/input-otp";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("InputOTP", () => {
	it("matches the React DOM", async () => {
		const react = await renderReact(
			createElement(ReactInputOTP, {
				length: 4,
				value: "12",
				onChange: () => {},
			}),
		);
		const vue = await renderVue(() =>
			h(InputOTP, { length: 4, modelValue: "12" }),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(
			Array.from(vue.querySelectorAll("input"), (input) => input.value),
		).toEqual(["1", "2", "", ""]);
	});

	it("types forward, steps back with arrows, and accepts a paste", async () => {
		const wrapper = mount(InputOTP, {
			props: {
				length: 4,
				modelValue: "",
				"onUpdate:modelValue": (value: string) =>
					wrapper.setProps({ modelValue: value }),
			},
			attachTo: document.body,
		});
		const slots = wrapper.findAll("input");
		await slots[0]?.setValue("7");
		expect(wrapper.props("modelValue")).toBe("7");
		expect(document.activeElement).toBe(slots[1]?.element);

		await slots[1]?.trigger("keydown", { key: "ArrowLeft" });
		expect(document.activeElement).toBe(slots[0]?.element);

		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", {
			value: { getData: () => "9 8 7" },
		});
		slots[0]?.element.dispatchEvent(paste);
		await wrapper.vm.$nextTick();
		expect(wrapper.props("modelValue")).toBe("987");
		expect(document.activeElement).toBe(slots[3]?.element);
		wrapper.unmount();
	});
});
