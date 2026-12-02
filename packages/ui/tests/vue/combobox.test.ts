import {
	Combobox as ReactCombobox,
	ComboboxInput as ReactComboboxInput,
} from "@senly/ui/react/combobox";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxGroupLabel,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxSeparator,
} from "../../src/vue/combobox";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Combobox", () => {
	it("matches the React DOM for the closed input", async () => {
		const react = await renderReact(
			createElement(
				ReactCombobox,
				null,
				createElement(ReactComboboxInput, { placeholder: "Search" }),
			),
		);
		const vue = await renderVue(() =>
			h(Combobox, null, () => h(ComboboxInput, { placeholder: "Search" })),
		);
		const except = { "combobox-input": ["aria-disabled", "type"] };
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
	});

	it("opens, filters, highlights, and selects with the keyboard", async () => {
		const wrapper = mount(Combobox, {
			attachTo: document.body,
			slots: {
				default: () => [
					h(ComboboxInput, { "aria-label": "Framework" }),
					h(ComboboxContent, null, () =>
						h(ComboboxList, null, () => [
							h(ComboboxEmpty, null, () => "No results"),
							h(ComboboxGroup, null, () => [
								h(ComboboxGroupLabel, null, () => "Web"),
								h(ComboboxItem, { value: "vue" }, () => "Vue"),
								h(ComboboxItem, { value: "svelte" }, () => "Svelte"),
							]),
							h(ComboboxSeparator),
						]),
					),
				],
			},
		});
		const input = wrapper.get("input");
		await input.setValue("sv");
		await flushPromises();
		expect(input.attributes("aria-expanded")).toBe("true");
		const content = document.querySelector('[data-slot="combobox-content"]');
		expect(content?.hasAttribute("data-open")).toBe(true);
		const items = () =>
			Array.from(
				document.querySelectorAll('[data-slot="combobox-item"]'),
				(item) => item.textContent,
			);
		expect(items()).toEqual(["Svelte"]);
		await input.trigger("keydown", { key: "ArrowDown" });
		expect(
			document
				.querySelector('[data-slot="combobox-item"]')
				?.hasAttribute("data-highlighted"),
		).toBe(true);
		await input.trigger("keydown", { key: "Enter" });
		await flushPromises();
		expect(wrapper.emitted("update:modelValue")).toEqual([["svelte"]]);
		expect(input.attributes("aria-expanded")).toBe("false");
		wrapper.unmount();
	});
});
