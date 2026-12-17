import { Checkbox as ReactCheckbox } from "@senly/ui/react/checkbox";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Checkbox } from "../../src/vue/checkbox";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Checkbox", () => {
	it.each([
		["checked", { defaultChecked: true }, { defaultValue: true }],
		[
			"indeterminate",
			{ indeterminate: true },
			{ defaultValue: "indeterminate" as const },
		],
		["disabled", { disabled: true }, { disabled: true }],
	])("matches the React DOM when %s", async (_, reactProps, vueProps) => {
		const react = await renderReact(
			createElement(ReactCheckbox, { "aria-label": "Terms", ...reactProps }),
		);
		const vue = await renderVue(() =>
			h(Checkbox, { "aria-label": "Terms", ...vueProps }),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
	});

	it("toggles from click and Space", async () => {
		const wrapper = mount(Checkbox, { attrs: { "aria-label": "Terms" } });
		const root = wrapper.get('[data-slot="checkbox"]');
		await root.trigger("click");
		expect(root.attributes()).toMatchObject({
			"aria-checked": "true",
			"data-checked": "",
		});
		await root.trigger("keydown", { key: " " });
		expect(wrapper.emitted("update:modelValue")).toEqual([[true], [false]]);
		expect(root.attributes()).toHaveProperty("data-unchecked");
	});

	it("toggles exactly once from a wrapping label, a for label, or the box inside a label", async () => {
		const host = await renderVue(() =>
			h("form", null, [
				h("label", { "data-testid": "wrap" }, [
					h(Checkbox, { name: "terms" }),
					"Terms",
				]),
				h("label", { for: "news", "data-testid": "for" }, "News"),
				h(Checkbox, { id: "news", name: "news", value: "yes" }),
			]),
		);
		const [terms, news] = Array.from(
			host.querySelectorAll<HTMLElement>('[data-slot="checkbox"]'),
		);
		const click = async (target: Element | null | undefined) => {
			target?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			await flushPromises();
		};

		await click(host.querySelector('[data-testid="wrap"]'));
		expect(terms?.getAttribute("aria-checked")).toBe("true");
		await click(terms);
		expect(terms?.getAttribute("aria-checked")).toBe("false");

		await click(host.querySelector('[data-testid="for"]'));
		expect(news?.getAttribute("aria-checked")).toBe("true");
		expect(news?.getAttribute("aria-labelledby")).toBe(
			host.querySelector('[data-testid="for"]')?.id,
		);

		const form = host.querySelector("form");
		expect(form ? Array.from(new FormData(form).entries()) : []).toEqual([
			["news", "yes"],
		]);
	});
});
