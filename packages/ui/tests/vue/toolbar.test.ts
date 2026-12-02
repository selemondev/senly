import {
	Toolbar as ReactToolbar,
	ToolbarButton as ReactToolbarButton,
	ToolbarGroup as ReactToolbarGroup,
	ToolbarLink as ReactToolbarLink,
	ToolbarSeparator as ReactToolbarSeparator,
} from "@senly/ui/react/toolbar";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";

import {
	Toolbar,
	ToolbarButton,
	ToolbarGroup,
	ToolbarLink,
	ToolbarSeparator,
} from "../../src/vue/toolbar";
import { expectParity } from "./layout-harness";

describe("Toolbar", () => {
	it.each(["horizontal", "vertical"] as const)(
		"matches the React DOM contract when %s",
		async (orientation) => {
			await expectParity(
				createElement(
					ReactToolbar,
					{ orientation, className: "consumer" },
					createElement(
						ReactToolbarGroup,
						null,
						createElement(ReactToolbarButton, null, "Bold"),
						createElement(ReactToolbarButton, { disabled: true }, "Italic"),
					),
					createElement(ReactToolbarSeparator),
					createElement(ReactToolbarLink, { href: "#docs" }, "Docs"),
				),
				() =>
					h(Toolbar, { orientation, class: "consumer" }, () => [
						h(ToolbarGroup, null, () => [
							h(ToolbarButton, null, () => "Bold"),
							h(ToolbarButton, { disabled: true }, () => "Italic"),
						]),
						h(ToolbarSeparator),
						h(ToolbarLink, { href: "#docs" }, () => "Docs"),
					]),
			);
		},
	);

	it("keeps disabled buttons reachable by arrow keys but inert", async () => {
		const onClick = vi.fn();
		const wrapper = mount(
			{
				render: () =>
					h(Toolbar, null, () => [
						h(ToolbarButton, null, () => "Bold"),
						h(ToolbarButton, { disabled: true, onClick }, () => "Italic"),
						h(ToolbarButton, null, () => "Underline"),
					]),
			},
			{ attachTo: document.body },
		);
		await flushPromises();
		const [bold, italic, underline] = wrapper.findAll("button");
		bold?.element.focus();
		await bold?.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement === italic?.element).toBe(true);
		await italic?.trigger("click");
		expect(onClick).not.toHaveBeenCalled();
		await italic?.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement === underline?.element).toBe(true);
		await underline?.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(document.activeElement === bold?.element).toBe(true);
	});

	it("disables every button in a disabled group", () => {
		const wrapper = mount({
			render: () =>
				h(Toolbar, null, () =>
					h(ToolbarGroup, { disabled: true }, () =>
						h(ToolbarButton, null, () => "Bold"),
					),
				),
		});
		expect(wrapper.get("button").attributes()).toMatchObject({
			"aria-disabled": "true",
			"data-disabled": "",
		});
	});
});
