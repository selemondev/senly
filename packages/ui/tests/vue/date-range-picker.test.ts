import { DateRangePicker as ReactDateRangePicker } from "@senly/ui/react/date-range-picker";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import { DateRangePicker } from "../../src/vue/date-range-picker";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

const minDate = new Date(2026, 8, 4);

describe("DateRangePicker", () => {
	it.each([
		["empty", undefined],
		["start only", { from: new Date(2026, 8, 9) }],
		["complete", { from: new Date(2026, 8, 10), to: new Date(2026, 8, 17) }],
	] as const)("matches React when %s", async (_name, value) => {
		const react = await renderReact(
			createElement(ReactDateRangePicker, {
				minDate,
				value,
				endLabel: "Return",
				locale: "en-US",
			}),
		);
		const vue = await renderVue(() =>
			h(DateRangePicker, {
				minDate,
				modelValue: value,
				endLabel: "Return",
				locale: "en-US",
			}),
		);
		const strip = (host: HTMLElement) =>
			snapshot(host).filter(
				({ attributes }) => attributes["data-today"] === undefined,
			);
		expect(strip(vue)).toEqual(strip(react));
		expect(vue.textContent?.replace(/\s+/g, "")).toBe(
			react.textContent?.replace(/\s+/g, ""),
		);
	});

	it("picks a start and an end day and counts the nights", async () => {
		const wrapper = mount(DateRangePicker, { props: { minDate } });
		await wrapper.get('[data-day="2026-09-10"] button').trigger("click");
		expect(wrapper.get(".senly-date-range-picker__status").text()).toBe(
			"Pick end date",
		);
		await wrapper.get('[data-day="2026-09-13"] button').trigger("click");
		expect(wrapper.get(".senly-date-range-picker__status").text()).toBe(
			"3 days",
		);
		expect(wrapper.emitted("update:modelValue")?.at(-1)?.[0]).toEqual({
			from: new Date(2026, 8, 10),
			to: new Date(2026, 8, 13),
		});
		await wrapper.get(".senly-date-range-picker__clear").trigger("click");
		expect(wrapper.get(".senly-date-range-picker__status").text()).toBe(
			"Add dates",
		);
		expect(wrapper.find(".rdp-selected").exists()).toBe(false);
	});

	it("applies a preset from the chosen start", async () => {
		const wrapper = mount(DateRangePicker, {
			props: { minDate, defaultValue: { from: new Date(2026, 8, 10) } },
		});
		const week = wrapper.findAll(".senly-date-range-picker__preset")[2];
		await week?.trigger("click");
		expect(wrapper.get(".senly-date-range-picker__status").text()).toBe(
			"7 days",
		);
		expect(week?.attributes("aria-pressed")).toBe("true");
	});
});
