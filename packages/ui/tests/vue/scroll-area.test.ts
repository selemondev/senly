import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { ScrollArea } from "../../src/vue/scroll-area";

describe("ScrollArea", () => {
	it("wraps content in a slotted viewport with the consumer class", () => {
		const wrapper = mount(ScrollArea, {
			attrs: { class: "consumer-class", style: "height: 120px" },
			slots: { default: () => h("div", "Scrollable content") },
		});
		const root = wrapper.get('[data-slot="scroll-area"]');
		expect(root.classes()).toEqual(["senly-scroll-area", "consumer-class"]);
		const viewport = root.get('[data-slot="scroll-area-viewport"]');
		expect(viewport.classes()).toContain("senly-scroll-area__viewport");
		expect(viewport.text()).toBe("Scrollable content");
	});
});
