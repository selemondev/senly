import {
	Accordion as ReactAccordion,
	AccordionContent as ReactAccordionContent,
	AccordionItem as ReactAccordionItem,
	AccordionTrigger as ReactAccordionTrigger,
} from "@senly/ui/react/accordion";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";

import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "../../src/vue/accordion";
import { expectParity, frames } from "./layout-harness";

describe("Accordion", () => {
	it("matches the React DOM contract for open, closed and disabled items", async () => {
		await expectParity(
			createElement(
				ReactAccordion,
				{ defaultValue: ["a"], className: "consumer" },
				createElement(
					ReactAccordionItem,
					{ value: "a" },
					createElement(ReactAccordionTrigger, null, "A"),
					createElement(ReactAccordionContent, null, "Body A"),
				),
				createElement(
					ReactAccordionItem,
					{ value: "b", disabled: true },
					createElement(ReactAccordionTrigger, null, "B"),
					createElement(ReactAccordionContent, null, "Body B"),
				),
			),
			() =>
				h(Accordion, { defaultValue: ["a"], class: "consumer" }, () => [
					h(AccordionItem, { value: "a" }, () => [
						h(AccordionTrigger, null, () => "A"),
						h(AccordionContent, null, () => "Body A"),
					]),
					h(AccordionItem, { value: "b", disabled: true }, () => [
						h(AccordionTrigger, null, () => "B"),
						h(AccordionContent, null, () => "Body B"),
					]),
				]),
		);
	});

	function renderAccordion(multiple: boolean) {
		const value = ref<string[]>([]);
		const wrapper = mount(
			{
				render: () =>
					h(
						Accordion,
						{
							multiple,
							modelValue: value.value,
							"onUpdate:modelValue": (next: string[]) => {
								value.value = next;
							},
						},
						() =>
							["one", "two"].map((item) =>
								h(AccordionItem, { value: item }, () => [
									h(AccordionTrigger, null, () => item),
									h(AccordionContent, null, () => `Body ${item}`),
								]),
							),
					),
			},
			{ attachTo: document.body },
		);
		return { value, wrapper };
	}

	it("opens one item at a time and closes it again in single mode", async () => {
		vi.useFakeTimers();
		const { value, wrapper } = renderAccordion(false);
		const [one, two] = wrapper.findAll("button");
		await one?.trigger("click");
		expect(value.value).toEqual(["one"]);
		expect(wrapper.text()).toContain("Body one");
		expect(one?.attributes()).toMatchObject({
			"aria-expanded": "true",
			"data-panel-open": "",
		});
		expect(one?.attributes("aria-controls")).toBe(
			wrapper.get("[role=region]").attributes("id"),
		);
		await two?.trigger("click");
		expect(value.value).toEqual(["two"]);
		await two?.trigger("click");
		expect(value.value).toEqual([]);
		await frames();
		expect(wrapper.find("[data-slot=accordion-content]").exists()).toBe(false);
		expect(two?.attributes()).not.toHaveProperty("aria-controls");
	});

	it("keeps several items open in multiple mode", async () => {
		const { value, wrapper } = renderAccordion(true);
		const [one, two] = wrapper.findAll("button");
		await one?.trigger("click");
		await two?.trigger("click");
		expect(value.value).toEqual(["one", "two"]);
		expect(
			wrapper.findAll("[data-slot=accordion-item][data-open]"),
		).toHaveLength(2);
	});

	it("moves focus between triggers with the arrow keys", async () => {
		const { wrapper } = renderAccordion(false);
		await flushPromises();
		const [one, two] = wrapper.findAll("button");
		one?.element.focus();
		await one?.trigger("keydown", { key: "ArrowDown" });
		expect(document.activeElement === two?.element).toBe(true);
	});
});
