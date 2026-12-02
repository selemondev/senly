import { Progress as ReactProgress } from "@senly/ui/react/progress";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Progress } from "../../src/vue/progress";
import { expectParity, renderReact, renderVue } from "./layout-harness";

describe("Progress", () => {
	it.each([
		["progressing", { value: 40 }],
		["indeterminate", { value: null }],
		["complete", { value: 100 }],
		["custom range", { value: 15, min: 10, max: 20 }],
		["formatted", { value: 3, max: 4, format: { style: "decimal" } }],
	] as const)("matches the React DOM contract: %s", async (_name, props) => {
		await expectParity(
			createElement(ReactProgress, { ...props, className: "consumer" }),
			() => h(Progress, { ...props, class: "consumer" }),
		);
	});

	it("sizes the indicator like React", async () => {
		const width = (host: HTMLElement) =>
			host.querySelector<HTMLElement>(".senly-progress__indicator")?.style
				.width;
		const react = await renderReact(
			createElement(ReactProgress, { value: 15, min: 10, max: 20 }),
		);
		const vue = await renderVue(() =>
			h(Progress, { value: 15, min: 10, max: 20 }),
		);
		expect(width(vue)).toBe(width(react));
	});

	it("names the value with getAriaValueText", () => {
		const wrapper = mount(Progress, {
			props: {
				value: 3,
				max: 4,
				getAriaValueText: (formatted: string) => `${formatted} done`,
			},
		});
		expect(wrapper.attributes("aria-valuetext")).toBe("75% done");
	});
});
