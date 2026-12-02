import { Button as ReactButton } from "@senly/ui/react/button";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";

import { Button } from "../../src/vue/button";
import { expectParity } from "./layout-harness";

describe("Button", () => {
	it.each([
		["default", {}],
		["variant and size", { variant: "outline", size: "sm" }],
		["disabled", { disabled: true }],
		["pending", { pending: true }],
		["submit", { type: "submit" }],
	] as const)("matches the React DOM contract: %s", async (_name, props) => {
		await expectParity(
			createElement(ReactButton, { ...props, className: "consumer" }, "Save"),
			() => h(Button, { ...props, class: "consumer" }, () => "Save"),
		);
	});

	it("blocks activation while pending but stays focusable", async () => {
		const onClick = vi.fn();
		const wrapper = mount(Button, {
			props: { pending: true },
			attrs: { onClick },
			slots: { default: () => "Save" },
			attachTo: document.body,
		});
		await wrapper.trigger("click");
		expect(onClick).not.toHaveBeenCalled();
		wrapper.element.focus();
		expect(document.activeElement).toBe(wrapper.element);
	});
});
