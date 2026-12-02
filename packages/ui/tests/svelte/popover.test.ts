import {
	Popover as ReactPopover,
	PopoverClose as ReactPopoverClose,
	PopoverContent as ReactPopoverContent,
	PopoverDescription as ReactPopoverDescription,
	PopoverTitle as ReactPopoverTitle,
	PopoverTrigger as ReactPopoverTrigger,
} from "@senly/ui/react/popover";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/popover-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

describe("Popover", () => {
	it("matches the React DOM contract when open", async () => {
		const except = { "popover-close": ["tabindex"] };
		const react = await reactSnapshot(
			createElement(
				ReactPopover,
				{ defaultOpen: true },
				createElement(ReactPopoverTrigger, null, "Open"),
				createElement(
					ReactPopoverContent,
					null,
					createElement(ReactPopoverTitle, null, "Title"),
					createElement(ReactPopoverDescription, null, "Details"),
					createElement(ReactPopoverClose, null, "Done"),
				),
			),
			except,
		);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});

	it("opens from the trigger, labels the popup and closes on Escape", async () => {
		render(Fixture);
		const trigger = screen.getByRole("button", { name: "Open" });

		await userEvent.click(trigger);
		const popup = await screen.findByRole("dialog");
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		expect(popup.getAttribute("aria-labelledby")).toBe(
			screen.getByText("Title").id,
		);
		expect(popup.getAttribute("aria-describedby")).toBe(
			screen.getByText("Details").id,
		);
		expect(popup.parentElement?.className).toBe("senly-popover__positioner");

		await userEvent.keyboard("{Escape}");
		await settle();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByTestId("open").textContent).toBe("false");
		expect(document.activeElement).toBe(trigger);
	});

	it("closes from PopoverClose", async () => {
		render(Fixture, { open: true });
		await userEvent.click(await screen.findByRole("button", { name: "Done" }));
		await settle();
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});
