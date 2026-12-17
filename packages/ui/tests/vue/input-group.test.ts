import {
	InputGroup as ReactInputGroup,
	InputGroupAddon as ReactInputGroupAddon,
	InputGroupButton as ReactInputGroupButton,
	InputGroupInput as ReactInputGroupInput,
	InputGroupText as ReactInputGroupText,
	InputGroupTextarea as ReactInputGroupTextarea,
} from "@senly/ui/react/input-group";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";

import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
	InputGroupText,
	InputGroupTextarea,
} from "../../src/vue/input-group";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("InputGroup", () => {
	it("matches the React DOM", async () => {
		const react = await renderReact(
			createElement(
				ReactInputGroup,
				null,
				createElement(
					ReactInputGroupAddon,
					null,
					createElement(ReactInputGroupText, null, "https://"),
				),
				createElement(ReactInputGroupInput, { placeholder: "site" }),
				createElement(
					ReactInputGroupAddon,
					{ align: "block-end" },
					createElement(ReactInputGroupButton, { size: "icon-xs" }, "Go"),
				),
				createElement(ReactInputGroupTextarea),
			),
		);
		const vue = await renderVue(() =>
			h(InputGroup, null, () => [
				h(InputGroupAddon, null, () =>
					h(InputGroupText, null, () => "https://"),
				),
				h(InputGroupInput, { placeholder: "site" }),
				h(InputGroupAddon, { align: "block-end" }, () =>
					h(InputGroupButton, { size: "icon-xs" }, () => "Go"),
				),
				h(InputGroupTextarea),
			]),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
	});

	it("moves an addon click into the control unless a button or handler stops it", async () => {
		const optOut = vi.fn((event: MouseEvent) => event.preventDefault());
		const vue = await renderVue(() =>
			h(InputGroup, null, () => [
				h(InputGroupAddon, { "data-testid": "plain" }, () => "@"),
				h(
					InputGroupAddon,
					{ "data-testid": "opt", onClick: optOut },
					() => "#",
				),
				h(InputGroupAddon, null, () => h(InputGroupButton, null, () => "Go")),
				h(InputGroupInput),
			]),
		);
		const input = vue.querySelector("input");
		const click = (target: Element | null) =>
			target?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);

		click(vue.querySelector('[data-testid="opt"]'));
		expect(optOut).toHaveBeenCalledOnce();
		expect(document.activeElement === input).toBe(false);

		click(vue.querySelector("button"));
		expect(document.activeElement === input).toBe(false);

		click(vue.querySelector('[data-testid="plain"]'));
		expect(document.activeElement).toBe(input);
	});
});
