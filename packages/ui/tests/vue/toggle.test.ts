import { Toggle as ReactToggle } from "@senly/ui/react/toggle";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Toggle, toggleVariants } from "../../src/vue/toggle";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Toggle", () => {
	it.each([
		[
			"pressed outline",
			{ variant: "outline", size: "lg", defaultPressed: true },
			{ variant: "outline", size: "lg", defaultValue: true },
		],
		["disabled", { disabled: true }, { disabled: true }],
	] as const)(
		"matches the React DOM when %s",
		async (_, reactProps, vueProps) => {
			const react = await renderReact(
				createElement(ReactToggle, reactProps, "B"),
			);
			const vue = await renderVue(() => h(Toggle, vueProps, () => "B"));
			expect(snapshot(vue)).toEqual(snapshot(react));
		},
	);

	it("exposes the same variant classes", () => {
		expect(toggleVariants({ size: "sm" })).toBe(
			"senly-toggle senly-toggle--default senly-toggle--sm",
		);
	});

	it("toggles pressed state on click", async () => {
		const wrapper = mount(Toggle, { slots: { default: () => "B" } });
		await wrapper.get("button").trigger("click");
		expect(wrapper.emitted("update:modelValue")).toEqual([[true]]);
		expect(wrapper.get("button").attributes()).toMatchObject({
			"aria-pressed": "true",
			"data-pressed": "",
		});
	});
});
