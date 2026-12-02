import { Toggle as ReactToggle } from "@senly/ui/react/toggle";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { createRawSnippet } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { toggleVariants } from "../../src/svelte/components/toggle-variants.js";
import Toggle from "../../src/svelte/components/toggle.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

describe("Toggle", () => {
	it.each([
		["pressed outline sm", { variant: "outline", size: "sm" }, true, false],
		["unpressed disabled", {}, false, true],
	] as const)(
		"matches the React DOM contract, %s",
		async (_, variant, pressed, disabled) => {
			const react = await renderReact(
				h(ReactToggle, { ...variant, defaultPressed: pressed, disabled }, "B"),
			);
			const { container } = render(Toggle, {
				...variant,
				pressed,
				disabled,
				children: text("B"),
			});

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);

	it("toggles aria-pressed and data-pressed on click", async () => {
		const onPressedChange = vi.fn();
		render(Toggle, {
			"aria-label": "Bold",
			onPressedChange,
			children: text("B"),
		});
		const button = screen.getByRole("button", { name: "Bold" });

		await userEvent.click(button);
		expect(onPressedChange).toHaveBeenCalledWith(true);
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(button.hasAttribute("data-pressed")).toBe(true);

		await userEvent.click(button);
		expect(button.getAttribute("aria-pressed")).toBe("false");
		expect(button.hasAttribute("data-pressed")).toBe(false);
	});

	it("does not toggle when disabled", async () => {
		render(Toggle, {
			"aria-label": "Bold",
			disabled: true,
			children: text("B"),
		});
		const button = screen.getByRole("button", { name: "Bold" });

		await userEvent.click(button);
		expect(button.getAttribute("aria-pressed")).toBe("false");
	});

	it("builds the same class list as React's toggleVariants", () => {
		expect(toggleVariants({ size: "lg", class: "x" })).toBe(
			"senly-toggle senly-toggle--default senly-toggle--lg x",
		);
	});
});
