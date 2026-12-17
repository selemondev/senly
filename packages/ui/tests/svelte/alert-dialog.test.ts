import {
	AlertDialog as ReactAlertDialog,
	AlertDialogClose as ReactAlertDialogClose,
	AlertDialogContent as ReactAlertDialogContent,
	AlertDialogDescription as ReactAlertDialogDescription,
	AlertDialogFooter as ReactAlertDialogFooter,
	AlertDialogHeader as ReactAlertDialogHeader,
	AlertDialogTitle as ReactAlertDialogTitle,
	AlertDialogTrigger as ReactAlertDialogTrigger,
} from "@senly/ui/react/alert-dialog";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/alert-dialog-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

function reactTree() {
	return createElement(
		ReactAlertDialog,
		{ defaultOpen: true },
		createElement(
			ReactAlertDialogTrigger,
			{ className: "consumer-class" },
			"Open",
		),
		createElement(
			ReactAlertDialogContent,
			null,
			createElement(
				ReactAlertDialogHeader,
				null,
				createElement(ReactAlertDialogTitle, null, "Confirm"),
				createElement(ReactAlertDialogDescription, null, "Are you sure?"),
			),
			createElement(
				ReactAlertDialogFooter,
				null,
				createElement(ReactAlertDialogClose, null, "Cancel"),
			),
		),
	);
}

describe("AlertDialog", () => {
	it("matches the React DOM contract when open", async () => {
		const except = { "alert-dialog-trigger": ["tabindex"] };
		const react = await reactSnapshot(reactTree(), except);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});

	it("opens as an alertdialog that ignores backdrop clicks", async () => {
		render(Fixture);
		await userEvent.click(screen.getByRole("button", { name: "Open" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(dialog.className).toBe("senly-dialog");
		const backdrop = document.querySelector<HTMLElement>(
			'[data-slot="alert-dialog-backdrop"]',
		);
		if (backdrop) {
			await userEvent.pointer({
				keys: "[MouseLeft]",
				target: backdrop,
				coords: { clientX: 500, clientY: 500 },
			});
		}
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("true");
	});

	it("closes from AlertDialogClose and returns focus to the trigger", async () => {
		render(Fixture);
		const trigger = screen.getByRole("button", { name: "Open" });
		await userEvent.click(trigger);
		await userEvent.click(
			await screen.findByRole("button", { name: "Cancel" }),
		);
		await settle();
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});
});
