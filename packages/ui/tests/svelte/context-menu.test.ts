import {
	ContextMenu as ReactContextMenu,
	ContextMenuContent as ReactContextMenuContent,
	ContextMenuGroup as ReactContextMenuGroup,
	ContextMenuItem as ReactContextMenuItem,
	ContextMenuLabel as ReactContextMenuLabel,
	ContextMenuSeparator as ReactContextMenuSeparator,
	ContextMenuShortcut as ReactContextMenuShortcut,
	ContextMenuTrigger as ReactContextMenuTrigger,
} from "@senly/ui/react/context-menu";
import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import Fixture from "./fixtures/context-menu-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

describe("ContextMenu", () => {
	it("matches the React DOM contract when open", async () => {
		const react = await reactSnapshot(
			createElement(
				ReactContextMenu,
				{ defaultOpen: true },
				createElement(ReactContextMenuTrigger, null, "Area"),
				createElement(
					ReactContextMenuContent,
					null,
					createElement(ReactContextMenuLabel, null, "L"),
					createElement(
						ReactContextMenuGroup,
						null,
						createElement(
							ReactContextMenuItem,
							null,
							"A",
							createElement(ReactContextMenuShortcut, null, "K"),
						),
					),
					createElement(ReactContextMenuSeparator),
					createElement(ReactContextMenuItem, { variant: "destructive" }, "B"),
				),
			),
		);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("opens on right click, selects an item and closes", async () => {
		const onCopy = vi.fn();
		render(Fixture, { onCopy });
		const area = screen.getByText("Area");

		await fireEvent.contextMenu(area, { clientX: 40, clientY: 40 });
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("true");
		expect(area.hasAttribute("data-popup-open")).toBe(true);

		await userEvent.click(await screen.findByRole("menuitem", { name: "A K" }));
		await settle();
		expect(onCopy).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("open").textContent).toBe("false");
	});
});
