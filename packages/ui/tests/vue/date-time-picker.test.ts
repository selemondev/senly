import { DateTimePicker as ReactDateTimePicker } from "@senly/ui/react/date-time-picker";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import type { DateTimePickerProps } from "../../src/vue/date-time-picker";
import { DateTimePicker } from "../../src/vue/date-time-picker";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

function trigger(host: HTMLElement) {
	return snapshot(
		host,
		".senly-date-time-picker, .senly-date-time-picker *",
	).map(({ tag, attributes }) => {
		const { "aria-haspopup": _a, tabindex: _t, ...kept } = attributes;
		return { tag, attributes: kept };
	});
}

async function open(value: string, props: Partial<DateTimePickerProps> = {}) {
	const wrapper = mount(DateTimePicker, {
		props: { modelValue: value, locale: "en-US", ...props },
		attachTo: document.body,
	});
	await wrapper.get(".senly-date-time-picker__trigger").trigger("click");
	await flushPromises();
	return wrapper;
}

function input(label: string) {
	const element = document.querySelector<HTMLInputElement>(
		`input[aria-label="${label}"]`,
	);
	if (!element) throw new Error(`missing ${label}`);
	return element;
}

describe("DateTimePicker DOM parity", () => {
	it.each([
		["empty", { value: "" }],
		["datetime", { value: "2026-09-07T14:05", clearable: true }],
		["date", { value: "2026-09-07", mode: "date" }],
	] as const)(
		"matches the React trigger when %s",
		async (_name, { value, ...props }) => {
			const react = await renderReact(
				createElement(ReactDateTimePicker, {
					value,
					onValueChange: () => {},
					locale: "en-US",
					...props,
				}),
			);
			const vue = await renderVue(() =>
				h(DateTimePicker, { modelValue: value, locale: "en-US", ...props }),
			);
			expect(trigger(vue)).toEqual(trigger(react));
			expect(vue.textContent).toBe(react.textContent);
		},
	);
});

describe("DateTimePicker behavior", () => {
	it("keeps the stored time when another day is picked", async () => {
		const wrapper = await open("2026-09-07T14:05");
		document
			.querySelector<HTMLButtonElement>('[data-day="2026-09-12"] button')
			?.click();
		await flushPromises();
		expect(wrapper.emitted("update:modelValue")?.[0]).toEqual([
			"2026-09-12T14:05",
		]);
		wrapper.unmount();
	});

	it("steps and types the hour and refuses out-of-range minutes", async () => {
		const wrapper = await open("2026-09-07T23:05");
		const hours = input("Hours");
		hours.dispatchEvent(
			new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
		);
		await flushPromises();
		expect(wrapper.emitted("update:modelValue")?.[0]).toEqual([
			"2026-09-07T00:05",
		]);
		const minutes = input("Minutes");
		minutes.value = "7a";
		minutes.dispatchEvent(new Event("input", { bubbles: true }));
		expect(wrapper.emitted("update:modelValue")?.[1]).toEqual([
			"2026-09-07T23:07",
		]);
		minutes.value = "75";
		minutes.dispatchEvent(new Event("input", { bubbles: true }));
		expect(wrapper.emitted("update:modelValue")).toHaveLength(2);
		wrapper.unmount();
	});

	it("jumps to a typed date and clamps to the minimum", async () => {
		const wrapper = await open("2026-09-07T08:00", { min: "2026-09-05T09:30" });
		const typed = document.querySelector<HTMLInputElement>(
			".senly-date-time-picker__typed-input",
		);
		if (!typed) throw new Error("missing typed input");
		typed.value = "2026-09-05";
		typed.dispatchEvent(new Event("input", { bubbles: true }));
		await flushPromises();
		expect(wrapper.emitted("update:modelValue")?.[0]).toEqual([
			"2026-09-05T09:30",
		]);
		expect(
			document.querySelector('[data-day="2026-09-04"]')?.classList,
		).toContain("rdp-disabled");
		wrapper.unmount();
	});

	it("closes after a day in date mode and clears from the trigger button", async () => {
		const wrapper = await open("2026-09-07", { mode: "date", clearable: true });
		document
			.querySelector<HTMLButtonElement>('[data-day="2026-09-09"] button')
			?.click();
		await flushPromises();
		expect(wrapper.emitted("update:modelValue")?.[0]).toEqual(["2026-09-09"]);
		expect(
			wrapper
				.get(".senly-date-time-picker__trigger")
				.attributes("aria-expanded"),
		).toBe("false");
		await wrapper.get(".senly-date-time-picker__clear").trigger("click");
		expect(wrapper.emitted("update:modelValue")?.[1]).toEqual([""]);
		expect(document.activeElement).toBe(
			wrapper.get(".senly-date-time-picker__trigger").element,
		);
		wrapper.unmount();
	});
});
