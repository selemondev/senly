import { Button as ReactButton } from "@senly/ui/react/button";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { createRawSnippet } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import Button from "../../src/svelte/components/button.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

describe("Button", () => {
	it.each([
		["default", {}],
		["disabled", { variant: "outline", size: "sm", disabled: true }],
		[
			"focusable when disabled",
			{ disabled: true, focusableWhenDisabled: true },
		],
		["pending", { pending: true }],
		[
			"pending submit",
			{ pending: true, type: "submit", variant: "destructive" },
		],
	] as const)("matches the React DOM contract when %s", async (_, props) => {
		const react = await renderReact(h(ReactButton, props, "Go"));
		const { container } = render(Button, { ...props, children: text("Go") });

		expect(snapshot(container)).toEqual(snapshot(react));
	});

	it("keeps a pending button focusable but blocks presses", async () => {
		const onclick = vi.fn();
		render(Button, { pending: true, onclick, children: text("Save") });
		const button = screen.getByRole("button", { name: "Save" });

		button.focus();
		expect(document.activeElement).toBe(button);
		await userEvent.click(button);
		await userEvent.keyboard("{Enter}");
		expect(onclick).not.toHaveBeenCalled();
	});
});
