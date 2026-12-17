import {
	Dialog as ReactDialog,
	DialogClose as ReactDialogClose,
	DialogContent as ReactDialogContent,
	DialogDescription as ReactDialogDescription,
	DialogFooter as ReactDialogFooter,
	DialogHeader as ReactDialogHeader,
	DialogTitle as ReactDialogTitle,
	DialogTrigger as ReactDialogTrigger,
} from "@senly/ui/react/dialog";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/dialog-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

function reactTree(
	contentProps: {
		showClose?: boolean;
		side?: "top" | "right" | "bottom" | "left";
	} = {},
) {
	return createElement(
		ReactDialog,
		{ defaultOpen: true },
		createElement(ReactDialogTrigger, { className: "consumer-class" }, "Open"),
		createElement(
			ReactDialogContent,
			contentProps,
			createElement(
				ReactDialogHeader,
				null,
				createElement(ReactDialogTitle, null, "Confirm"),
				createElement(ReactDialogDescription, null, "Are you sure?"),
			),
			createElement(
				ReactDialogFooter,
				null,
				createElement(ReactDialogClose, null, "Cancel"),
			),
		),
	);
}

describe("Dialog", () => {
	it("matches the React DOM contract when open", async () => {
		const except = { "dialog-trigger": ["tabindex"] };
		const react = await reactSnapshot(reactTree(), except);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});

	it("matches the React DOM contract without the close button", async () => {
		const react = await reactSnapshot(reactTree({ showClose: false }));
		render(Fixture, { open: true, showClose: false });
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("opens from the trigger, labels the dialog and closes on Escape", async () => {
		render(Fixture);
		const trigger = screen.getByRole("button", { name: "Open" });
		expect(trigger.hasAttribute("data-popup-open")).toBe(false);

		await userEvent.click(trigger);
		const dialog = await screen.findByRole("dialog");
		expect(dialog.hasAttribute("data-open")).toBe(true);
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		expect(dialog.getAttribute("aria-labelledby")).toBe(
			screen.getByText("Confirm").id,
		);
		expect(dialog.getAttribute("aria-describedby")).toBe(
			screen.getByText("Are you sure?").id,
		);
		expect(screen.getByTestId("open").textContent).toBe("true");

		await userEvent.keyboard("{Escape}");
		await settle();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByTestId("open").textContent).toBe("false");
		expect(document.activeElement).toBe(trigger);
	});

	it("closes from the X button", async () => {
		render(Fixture, { open: true });
		await userEvent.click(await screen.findByRole("button", { name: "Close" }));
		await settle();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("closes when the backdrop is clicked", async () => {
		render(Fixture, { open: true });
		await screen.findByRole("dialog");
		const backdrop = document.querySelector<HTMLElement>(
			'[data-slot="dialog-backdrop"]',
		);
		expect(backdrop).not.toBeNull();
		if (backdrop) {
			await userEvent.pointer({
				keys: "[MouseLeft]",
				target: backdrop,
				coords: { clientX: 500, clientY: 500 },
			});
		}
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("false");
	});
});
