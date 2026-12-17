import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../../src/vue/select";

function mountSelect() {
	return mount(
		{
			render: () =>
				h(Select, null, () => [
					h(SelectTrigger, { "aria-label": "Fruit" }, () => h(SelectValue)),
					h(SelectContent, null, () => [
						h(SelectItem, { value: "apple" }, () => "Apple"),
						h(SelectItem, { value: "pear" }, () => "Pear"),
					]),
				]),
		},
		{ attachTo: document.body },
	);
}

async function settle() {
	await flushPromises();
	await new Promise((resolve) => setTimeout(resolve, 20));
	await flushPromises();
}

function focusFirstItem() {
	document.querySelector<HTMLElement>("[data-slot=select-item]")?.focus();
}

const highlighted = () =>
	Array.from(
		document.querySelectorAll("[data-slot=select-item][data-highlighted]"),
		(item) => item.textContent,
	);

describe("Select highlight", () => {
	it("shows no highlighted option after a pointer open until the keyboard moves", async () => {
		const wrapper = mountSelect();
		const trigger = wrapper.get("[data-slot=select-trigger]").element;
		trigger.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				cancelable: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
		await settle();
		const content = document.querySelector("[data-slot=select-content]");
		expect(content).not.toBeNull();
		focusFirstItem();
		await settle();
		expect(highlighted()).toEqual([]);
		expect(document.activeElement).toBe(content);

		content?.dispatchEvent(
			new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
		);
		await settle();
		expect(highlighted()).toHaveLength(1);
		wrapper.unmount();
	});

	it("highlights an option when opened from the keyboard", async () => {
		const wrapper = mountSelect();
		await wrapper
			.get("[data-slot=select-trigger]")
			.trigger("keydown", { key: "Enter" });
		await settle();
		focusFirstItem();
		await settle();
		expect(highlighted()).toEqual(["Apple"]);
		wrapper.unmount();
	});
});
