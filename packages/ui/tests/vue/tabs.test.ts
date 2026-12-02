import {
	Tabs as ReactTabs,
	TabsContent as ReactTabsContent,
	TabsList as ReactTabsList,
	TabsTrigger as ReactTabsTrigger,
} from "@senly/ui/react/tabs";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import type { StringOrNumber } from "reka-ui";
import { describe, expect, it } from "vitest";
import { h, ref } from "vue";

import type { TabsListProps, TabsProps } from "../../src/vue/tabs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../src/vue/tabs";
import { expectParity } from "./layout-harness";

interface VueTabsProps extends TabsProps {
	class?: string;
	"onUpdate:modelValue"?: (value: StringOrNumber) => void;
}

function vueTabs(props: VueTabsProps, listProps: TabsListProps = {}) {
	return h(Tabs, props, () => [
		h(TabsList, listProps, () => [
			h(TabsTrigger, { value: "a" }, () => "A"),
			h(TabsTrigger, { value: "b", disabled: true }, () => "B"),
			h(TabsTrigger, { value: "c" }, () => "C"),
		]),
		h(TabsContent, { value: "a" }, () => "Panel A"),
		h(TabsContent, { value: "b" }, () => "Panel B"),
		h(TabsContent, { value: "c" }, () => "Panel C"),
	]);
}

describe("Tabs", () => {
	it("matches the React DOM contract", async () => {
		await expectParity(
			createElement(
				ReactTabs,
				{ defaultValue: "a", className: "consumer" },
				createElement(
					ReactTabsList,
					null,
					createElement(ReactTabsTrigger, { value: "a" }, "A"),
					createElement(ReactTabsTrigger, { value: "b", disabled: true }, "B"),
					createElement(ReactTabsTrigger, { value: "c" }, "C"),
				),
				createElement(ReactTabsContent, { value: "a" }, "Panel A"),
				createElement(ReactTabsContent, { value: "b" }, "Panel B"),
				createElement(ReactTabsContent, { value: "c" }, "Panel C"),
			),
			() => vueTabs({ defaultValue: "a", class: "consumer" }),
		);
	});

	it("selects the first enabled tab when no value is given", async () => {
		const wrapper = mount({ render: () => vueTabs({}) });
		await flushPromises();
		expect(wrapper.get("[role=tabpanel]").text()).toBe("Panel A");
		expect(
			wrapper.findAll<HTMLButtonElement>("[role=tab]")[0]?.attributes(),
		).toHaveProperty("data-active");
	});

	it("updates v-model on click and ignores disabled tabs", async () => {
		const value = ref<StringOrNumber>("a");
		const wrapper = mount(
			{
				render: () =>
					vueTabs({
						modelValue: value.value,
						"onUpdate:modelValue": (next: StringOrNumber) => {
							value.value = next;
						},
					}),
			},
			{ attachTo: document.body },
		);
		const [, b, c] = wrapper.findAll<HTMLButtonElement>("[role=tab]");
		await b?.trigger("mousedown", { button: 0 });
		expect(value.value).toBe("a");
		await c?.trigger("mousedown", { button: 0 });
		expect(value.value).toBe("c");
		expect(wrapper.get("[role=tabpanel]").text()).toBe("Panel C");
		expect(c?.attributes("aria-controls")).toBe(
			wrapper.get("[role=tabpanel]").attributes("id"),
		);
	});

	it("moves focus with the arrow keys and selects only on Enter by default", async () => {
		const wrapper = mount(
			{ render: () => vueTabs({ defaultValue: "a" }) },
			{ attachTo: document.body },
		);
		await flushPromises();
		const [a, , c] = wrapper.findAll<HTMLButtonElement>("[role=tab]");
		a?.element.focus();
		await a?.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement === c?.element).toBe(true);
		expect(wrapper.get("[role=tabpanel]").text()).toBe("Panel A");
		await c?.trigger("keydown", { key: "Enter" });
		expect(wrapper.get("[role=tabpanel]").text()).toBe("Panel C");
	});

	it("selects on focus with activateOnFocus", async () => {
		const wrapper = mount(
			{
				render: () => vueTabs({ defaultValue: "a" }, { activateOnFocus: true }),
			},
			{ attachTo: document.body },
		);
		await flushPromises();
		const [a, , c] = wrapper.findAll<HTMLButtonElement>("[role=tab]");
		a?.element.focus();
		await a?.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement === c?.element).toBe(true);
		expect(wrapper.get("[role=tabpanel]").text()).toBe("Panel C");
	});
});
