import { Calendar as ReactCalendar } from "@senly/ui/react/calendar";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import { Calendar } from "../../src/vue/calendar";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

const month = new Date(2026, 8, 1);
const today = new Date(2026, 8, 3);

describe("Calendar DOM parity", () => {
	it.each([
		[
			"single",
			{
				mode: "single",
				selected: new Date(2026, 8, 10),
				disabled: { before: new Date(2026, 8, 2) },
			},
		],
		[
			"range",
			{
				mode: "range",
				selected: { from: new Date(2026, 8, 10), to: new Date(2026, 8, 12) },
				weekStartsOn: 1,
				showOutsideDays: false,
				startMonth: month,
			},
		],
	] as const)("matches React in %s mode", async (_name, props) => {
		const react = await renderReact(
			createElement(ReactCalendar, {
				...props,
				month,
				today,
				onSelect: () => {},
			}),
		);
		const vue = await renderVue(() =>
			h(Calendar, { ...props, month, today, onSelect: () => {} }),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(vue.textContent).toBe(react.textContent);
	});
});

describe("Calendar behavior", () => {
	it("selects a clicked day and clears it on a second click", async () => {
		const wrapper = mount(Calendar, {
			props: { mode: "single", defaultMonth: month, today },
			attachTo: document.body,
		});
		await wrapper.get('[data-day="2026-09-10"] button').trigger("click");
		expect(
			wrapper.get('[data-day="2026-09-10"]').attributes("aria-selected"),
		).toBe("true");
		const first = wrapper.emitted("update:selected")?.[0]?.[0];
		expect(first).toEqual(new Date(2026, 8, 10));
		await wrapper.get('[data-day="2026-09-10"] button').trigger("click");
		expect(wrapper.emitted("update:selected")?.[1]?.[0]).toBeUndefined();
		wrapper.unmount();
	});

	it("builds a range from two clicks", async () => {
		const wrapper = mount(Calendar, {
			props: { mode: "range", defaultMonth: month, today },
		});
		await wrapper.get('[data-day="2026-09-10"] button').trigger("click");
		await wrapper.get('[data-day="2026-09-14"] button').trigger("click");
		expect(wrapper.get('[data-day="2026-09-10"]').classes()).toContain(
			"rdp-range_start",
		);
		expect(wrapper.get('[data-day="2026-09-12"]').classes()).toContain(
			"rdp-range_middle",
		);
		expect(wrapper.get('[data-day="2026-09-14"]').classes()).toContain(
			"rdp-range_end",
		);
	});

	it("moves focus with arrow keys and pages to the next month", async () => {
		const wrapper = mount(Calendar, {
			props: { mode: "single", defaultMonth: month, today },
			attachTo: document.body,
		});
		const start = wrapper.get('[data-day="2026-09-03"] button');
		expect(start.attributes("tabindex")).toBe("0");
		await start.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement?.closest("td")?.dataset.day).toBe(
			"2026-09-04",
		);
		await wrapper
			.get('[data-day="2026-09-04"] button')
			.trigger("keydown", { key: "PageDown" });
		await flushPromises();
		expect(wrapper.get(".senly-calendar__caption-month").text()).toBe(
			"October",
		);
		expect(document.activeElement?.closest("td")?.dataset.day).toBe(
			"2026-10-04",
		);
		wrapper.unmount();
	});

	it("navigates months and respects startMonth", async () => {
		const wrapper = mount(Calendar, {
			props: { defaultMonth: month, startMonth: month, today },
		});
		const previous = wrapper.get(".rdp-button_previous");
		expect(previous.attributes("aria-disabled")).toBe("true");
		await wrapper.get(".rdp-button_next").trigger("click");
		expect(wrapper.emitted("update:month")?.[0]?.[0]).toEqual(
			new Date(2026, 9, 1),
		);
		expect(wrapper.get(".senly-calendar__caption-month").text()).toBe(
			"October",
		);
	});
});
