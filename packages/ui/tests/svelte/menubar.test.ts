import {
	Menubar as ReactMenubar,
	MenubarContent as ReactMenubarContent,
	MenubarGroup as ReactMenubarGroup,
	MenubarItem as ReactMenubarItem,
	MenubarLabel as ReactMenubarLabel,
	MenubarMenu as ReactMenubarMenu,
	MenubarSeparator as ReactMenubarSeparator,
	MenubarShortcut as ReactMenubarShortcut,
	MenubarTrigger as ReactMenubarTrigger,
} from "@senly/ui/react/menubar";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/menubar-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

describe("Menubar", () => {
	it("matches the React DOM contract with the first menu open", async () => {
		const react = await reactSnapshot(
			createElement(
				ReactMenubar,
				null,
				createElement(
					ReactMenubarMenu,
					{ defaultOpen: true },
					createElement(ReactMenubarTrigger, null, "File"),
					createElement(
						ReactMenubarContent,
						null,
						createElement(ReactMenubarLabel, null, "L"),
						createElement(
							ReactMenubarGroup,
							null,
							createElement(
								ReactMenubarItem,
								null,
								"New",
								createElement(ReactMenubarShortcut, null, "K"),
							),
						),
						createElement(ReactMenubarSeparator),
						createElement(ReactMenubarItem, { variant: "destructive" }, "Del"),
					),
				),
				createElement(
					ReactMenubarMenu,
					null,
					createElement(ReactMenubarTrigger, null, "Edit"),
					createElement(
						ReactMenubarContent,
						null,
						createElement(ReactMenubarItem, null, "Undo"),
					),
				),
			),
		);
		render(Fixture, { value: "file" });
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("opens a menu on click and moves to the next menu with ArrowRight", async () => {
		render(Fixture);
		const file = screen.getByRole("menuitem", { name: "File" });

		await userEvent.click(file);
		await screen.findByRole("menu");
		expect(screen.getByTestId("value").textContent).toBe("file");
		expect(file.hasAttribute("data-popup-open")).toBe(true);

		await userEvent.keyboard("{ArrowRight}");
		await settle();
		expect(screen.getByTestId("value").textContent).toBe("edit");
		expect(
			screen
				.getByRole("menuitem", { name: "Edit" })
				.hasAttribute("data-popup-open"),
		).toBe(true);

		await userEvent.keyboard("{Escape}");
		await settle();
		expect(screen.getByTestId("value").textContent).toBe("");
	});
});
