import { DatePicker as ReactDatePicker } from "@senly/ui/react/date-picker";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import { DatePicker } from "../../src/vue/date-picker";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

describe("DatePicker", () => {
	it.each([
		["empty", { placeholder: "When?" }],
		["with a value", { value: new Date(2026, 8, 7), locale: "en-US" }],
	] as const)("matches the React trigger when %s", async (_name, props) => {
		const react = await renderReact(createElement(ReactDatePicker, props));
		const { value, ...rest } = { value: undefined, ...props };
		const vue = await renderVue(() =>
			h(DatePicker, { ...rest, modelValue: value }),
		);
		const pick = (host: HTMLElement) =>
			snapshot(host, ".senly-date-picker, .senly-date-picker *").map(
				({ tag, attributes }) => {
					const { "aria-haspopup": _a, tabindex: _t, ...kept } = attributes;
					return { tag, attributes: kept };
				},
			);
		expect(pick(vue)).toEqual(pick(react));
		expect(vue.textContent).toBe(react.textContent);
	});

	it("opens, picks a day, emits it and closes", async () => {
		const wrapper = mount(DatePicker, {
			props: { defaultValue: new Date(2026, 8, 7), locale: "en-US" },
			attachTo: document.body,
		});
		await wrapper.get('[data-slot="date-picker"]').trigger("click");
		await flushPromises();
		const day = document.querySelector<HTMLButtonElement>(
			'[data-day="2026-09-12"] button',
		);
		expect(day).not.toBeNull();
		day?.click();
		await flushPromises();
		expect(wrapper.emitted("update:modelValue")?.[0]?.[0]).toEqual(
			new Date(2026, 8, 12),
		);
		expect(wrapper.get(".senly-date-picker__value").text()).toBe(
			"Sep 12, 2026",
		);
		expect(
			wrapper.get('[data-slot="date-picker"]').attributes("aria-expanded"),
		).toBe("false");
		wrapper.unmount();
	});
});
