import {
	DropdownMenu as ReactDropdownMenu,
	DropdownMenuCheckboxItem as ReactDropdownMenuCheckboxItem,
	DropdownMenuContent as ReactDropdownMenuContent,
	DropdownMenuGroup as ReactDropdownMenuGroup,
	DropdownMenuItem as ReactDropdownMenuItem,
	DropdownMenuLabel as ReactDropdownMenuLabel,
	DropdownMenuRadioGroup as ReactDropdownMenuRadioGroup,
	DropdownMenuRadioItem as ReactDropdownMenuRadioItem,
	DropdownMenuSeparator as ReactDropdownMenuSeparator,
	DropdownMenuShortcut as ReactDropdownMenuShortcut,
	DropdownMenuTrigger as ReactDropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import Fixture from "./fixtures/dropdown-menu-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

describe("DropdownMenu", () => {
	it("matches the React DOM contract when open", async () => {
		const react = await reactSnapshot(
			createElement(
				ReactDropdownMenu,
				{ defaultOpen: true },
				createElement(ReactDropdownMenuTrigger, null, "Open"),
				createElement(
					ReactDropdownMenuContent,
					null,
					createElement(ReactDropdownMenuLabel, null, "L"),
					createElement(
						ReactDropdownMenuGroup,
						null,
						createElement(
							ReactDropdownMenuItem,
							null,
							"A",
							createElement(ReactDropdownMenuShortcut, null, "K"),
						),
						createElement(
							ReactDropdownMenuItem,
							{ variant: "destructive", disabled: true },
							"B",
						),
					),
					createElement(ReactDropdownMenuSeparator),
					createElement(
						ReactDropdownMenuCheckboxItem,
						{ defaultChecked: true },
						"Chk",
					),
					createElement(ReactDropdownMenuCheckboxItem, null, "Unchk"),
					createElement(
						ReactDropdownMenuRadioGroup,
						{ defaultValue: "a" },
						createElement(ReactDropdownMenuRadioItem, { value: "a" }, "RA"),
						createElement(ReactDropdownMenuRadioItem, { value: "b" }, "RB"),
					),
				),
			),
		);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("opens with the keyboard, moves the highlight and selects an item", async () => {
		const onEdit = vi.fn();
		render(Fixture, { onEdit });
		const trigger = screen.getByRole("button", { name: "Open" });

		trigger.focus();
		await userEvent.keyboard("{Enter}");
		const menu = await screen.findByRole("menu");
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		expect(menu.parentElement?.className).toBe("senly-menu__positioner");

		const first = screen.getByRole("menuitem", { name: "A K" });
		expect(first.hasAttribute("data-highlighted")).toBe(true);
		await userEvent.keyboard("{ArrowDown}");
		const checkbox = screen.getByRole("menuitemcheckbox", { name: "Chk" });
		expect(checkbox.hasAttribute("data-highlighted")).toBe(true);
		expect(first.hasAttribute("data-highlighted")).toBe(false);
		await userEvent.keyboard("{ArrowUp}");
		expect(first.hasAttribute("data-highlighted")).toBe(true);

		await userEvent.keyboard("{Enter}");
		await settle();
		expect(onEdit).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	it("toggles checkbox items and picks radio items through bind", async () => {
		render(Fixture, { open: true });
		const state = screen.getByTestId("state");

		const checkbox = await screen.findByRole("menuitemcheckbox", {
			name: "Chk",
		});
		expect(checkbox.hasAttribute("data-checked")).toBe(true);
		await userEvent.click(checkbox);
		expect(state.textContent).toBe("false|false|a");

		await userEvent.click(screen.getByRole("button", { name: "Open" }));
		const radio = await screen.findByRole("menuitemradio", { name: "RB" });
		await userEvent.click(radio);
		expect(state.textContent).toBe("false|false|b");
	});

	it("skips the disabled item", async () => {
		render(Fixture, { open: true });
		const disabled = await screen.findByRole("menuitem", { name: "B" });
		expect(disabled.getAttribute("aria-disabled")).toBe("true");
		expect(disabled.hasAttribute("data-disabled")).toBe(true);
	});
});
