import {
	Sheet as ReactSheet,
	SheetClose as ReactSheetClose,
	SheetContent as ReactSheetContent,
	SheetDescription as ReactSheetDescription,
	SheetFooter as ReactSheetFooter,
	SheetHeader as ReactSheetHeader,
	SheetTitle as ReactSheetTitle,
	SheetTrigger as ReactSheetTrigger,
} from "@senly/ui/react/sheet";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/sheet-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

function reactTree(
	contentProps: {
		showClose?: boolean;
		side?: "top" | "right" | "bottom" | "left";
	} = {},
) {
	return createElement(
		ReactSheet,
		{ defaultOpen: true },
		createElement(ReactSheetTrigger, { className: "consumer-class" }, "Open"),
		createElement(
			ReactSheetContent,
			contentProps,
			createElement(
				ReactSheetHeader,
				null,
				createElement(ReactSheetTitle, null, "Confirm"),
				createElement(ReactSheetDescription, null, "Are you sure?"),
			),
			createElement(
				ReactSheetFooter,
				null,
				createElement(ReactSheetClose, null, "Cancel"),
			),
		),
	);
}

describe("Sheet", () => {
	it.each(["right", "left"] as const)(
		"matches the React DOM contract on the %s side",
		async (side) => {
			const except = { "sheet-trigger": ["tabindex"] };
			const react = await reactSnapshot(reactTree({ side }), except);
			render(Fixture, { open: true, side });
			await settle();
			expect(snapshot(document.body, except)).toEqual(react);
		},
	);

	it("opens from the trigger and closes from the X button", async () => {
		render(Fixture, { side: "bottom" });
		await userEvent.click(screen.getByRole("button", { name: "Open" }));
		const sheet = await screen.findByRole("dialog");
		expect(sheet.className).toBe("senly-sheet senly-sheet--bottom");
		expect(sheet.dataset.side).toBe("bottom");

		await userEvent.click(screen.getByRole("button", { name: "Close" }));
		await settle();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByTestId("open").textContent).toBe("false");
	});
});
