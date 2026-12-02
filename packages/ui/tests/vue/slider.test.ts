import { Slider as ReactSlider } from "@senly/ui/react/slider";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Slider } from "../../src/vue/slider";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Slider", () => {
	it("matches the React DOM", async () => {
		const react = await renderReact(
			createElement(ReactSlider, { defaultValue: 30 }),
		);
		const vue = await renderVue(() => h(Slider, { defaultValue: 30 }));
		const except = {
			slider: ["aria-disabled"],
			"senly-slider__thumb": ["role", "tabindex"],
		};
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
	});

	it("steps with arrow keys and keeps a number value shape", async () => {
		const wrapper = mount(Slider, {
			props: { defaultValue: 30 },
			attachTo: document.body,
		});
		const thumb = wrapper.get(".senly-slider__thumb");
		await thumb.trigger("keydown", { key: "ArrowRight" });
		await thumb.trigger("keydown", { key: "End" });
		expect(wrapper.emitted("update:modelValue")).toEqual([[31], [100]]);
		expect(thumb.attributes("aria-valuenow")).toBe("100");
		wrapper.unmount();
	});

	it("keeps an array value shape for ranges", async () => {
		const wrapper = mount(Slider, {
			props: { modelValue: [20, 60] },
			attachTo: document.body,
		});
		const thumbs = wrapper.findAll(".senly-slider__thumb");
		expect(thumbs).toHaveLength(2);
		await thumbs[0]?.trigger("keydown", { key: "Home" });
		expect(wrapper.emitted("update:modelValue")).toEqual([[[0, 60]]]);
		wrapper.unmount();
	});

	it("positions the thumb and indicator with the same inline styles as React", async () => {
		const react = await renderReact(
			createElement(ReactSlider, { defaultValue: 40 }),
		);
		const vue = await renderVue(() => h(Slider, { defaultValue: 40 }));
		for (const part of [".senly-slider__thumb", ".senly-slider__indicator"]) {
			expect(vue.querySelector(part)?.getAttribute("style")).toBe(
				react.querySelector(part)?.getAttribute("style") ?? "",
			);
		}
	});
});
