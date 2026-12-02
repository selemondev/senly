import {
	Drawer as ReactDrawer,
	DrawerClose as ReactDrawerClose,
	DrawerContent as ReactDrawerContent,
	DrawerDescription as ReactDrawerDescription,
	DrawerFooter as ReactDrawerFooter,
	DrawerHeader as ReactDrawerHeader,
	DrawerTitle as ReactDrawerTitle,
	DrawerTrigger as ReactDrawerTrigger,
} from "@senly/ui/react/drawer";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/drawer-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

function reactTree() {
	return createElement(
		ReactDrawer,
		{ defaultOpen: true },
		createElement(ReactDrawerTrigger, { className: "consumer-class" }, "Open"),
		createElement(
			ReactDrawerContent,
			null,
			createElement(
				ReactDrawerHeader,
				null,
				createElement(ReactDrawerTitle, null, "Confirm"),
				createElement(ReactDrawerDescription, null, "Are you sure?"),
			),
			createElement(
				ReactDrawerFooter,
				null,
				createElement(ReactDrawerClose, null, "Cancel"),
			),
		),
	);
}

describe("Drawer", () => {
	it("matches the React DOM contract when open", async () => {
		const except = { "drawer-trigger": ["tabindex"] };
		const react = await reactSnapshot(reactTree(), except);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});

	it("renders the handle first and closes from DrawerClose", async () => {
		render(Fixture);
		await userEvent.click(screen.getByRole("button", { name: "Open" }));
		const drawer = await screen.findByRole("dialog");
		expect(drawer.firstElementChild?.className).toBe("senly-drawer__handle");
		expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

		await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await settle();
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});
