import {
	Collapsible as ReactCollapsible,
	CollapsibleContent as ReactCollapsibleContent,
	CollapsibleTrigger as ReactCollapsibleTrigger,
} from "@senly/ui/react/collapsible";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";

import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../../src/vue/collapsible";
import { expectParity, frames } from "./layout-harness";

describe("Collapsible", () => {
	it.each([true, false])(
		"matches the React DOM contract with defaultOpen=%s",
		async (defaultOpen) => {
			await expectParity(
				createElement(
					ReactCollapsible,
					{ defaultOpen, className: "consumer" },
					createElement(ReactCollapsibleTrigger, null, "Toggle"),
					createElement(
						ReactCollapsibleContent,
						{ className: "inner" },
						"Body",
					),
				),
				() =>
					h(Collapsible, { defaultOpen, class: "consumer" }, () => [
						h(CollapsibleTrigger, null, () => "Toggle"),
						h(CollapsibleContent, { class: "inner" }, () => "Body"),
					]),
			);
		},
	);

	it("toggles a controlled panel and unmounts it once closed", async () => {
		vi.useFakeTimers();
		const open = ref(false);
		const wrapper = mount({
			render: () =>
				h(
					Collapsible,
					{
						open: open.value,
						"onUpdate:open": (next: boolean) => {
							open.value = next;
						},
					},
					() => [
						h(CollapsibleTrigger, null, () => "Toggle"),
						h(CollapsibleContent, null, () => "Body"),
					],
				),
		});
		const trigger = wrapper.get("button");
		await trigger.trigger("click");
		expect(open.value).toBe(true);
		expect(wrapper.get("[data-slot=collapsible]").attributes()).toHaveProperty(
			"data-open",
		);
		const panel = wrapper.get("[data-slot=collapsible-content]");
		expect(trigger.attributes("aria-controls")).toBe(panel.attributes("id"));
		await trigger.trigger("click");
		expect(open.value).toBe(false);
		await frames();
		expect(wrapper.find("[data-slot=collapsible-content]").exists()).toBe(
			false,
		);
		expect(trigger.attributes()).not.toHaveProperty("aria-controls");
	});

	it("ignores the trigger while disabled", async () => {
		const wrapper = mount({
			render: () =>
				h(Collapsible, { disabled: true }, () => [
					h(CollapsibleTrigger, null, () => "Toggle"),
					h(CollapsibleContent, null, () => "Body"),
				]),
		});
		await wrapper.get("button").trigger("click");
		expect(wrapper.find("[data-slot=collapsible-content]").exists()).toBe(
			false,
		);
	});

	it("keeps a closed panel hidden in the DOM with keepMounted", async () => {
		const wrapper = mount({
			render: () =>
				h(Collapsible, null, () => [
					h(CollapsibleTrigger, null, () => "Toggle"),
					h(CollapsibleContent, { keepMounted: true }, () => "Body"),
				]),
		});
		expect(
			wrapper.get("[data-slot=collapsible-content]").attributes(),
		).toHaveProperty("hidden");
	});
});
