import {
	Tooltip as ReactTooltip,
	TooltipContent as ReactTooltipContent,
	TooltipProvider as ReactTooltipProvider,
	TooltipTrigger as ReactTooltipTrigger,
} from "@senly/ui/react/tooltip";
import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/tooltip-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

describe("Tooltip", () => {
	it("matches the React DOM contract when open", async () => {
		const except = { "tooltip-trigger": ["tabindex"] };
		const react = await reactSnapshot(
			createElement(
				ReactTooltipProvider,
				null,
				createElement(
					ReactTooltip,
					{ defaultOpen: true },
					createElement(ReactTooltipTrigger, null, "Open"),
					createElement(ReactTooltipContent, null, "Tip"),
				),
			),
			except,
		);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});

	it("opens on keyboard focus, describes the trigger and closes on Escape", async () => {
		render(Fixture);
		const trigger = screen.getByRole("button", { name: "Open" });

		await fireEvent.focus(trigger);
		await settle();
		const tip = document.querySelector('[data-slot="tooltip-content"]');
		expect(tip?.textContent).toBe("Tip");
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		expect(trigger.getAttribute("aria-describedby")).toBe(tip?.id);

		await userEvent.keyboard("{Escape}");
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("false");
	});

	it("opens after the delay when the pointer enters the trigger without moving", async () => {
		render(Fixture, { delay: 100 });
		const trigger = screen.getByRole("button", { name: "Open" });

		trigger.dispatchEvent(
			new PointerEvent("pointerenter", { pointerType: "mouse" }),
		);
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("false");
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(screen.getByTestId("open").textContent).toBe("true");
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
	});

	it("works without a TooltipProvider", async () => {
		render(Fixture, { open: true, provider: false });
		await settle();
		expect(
			document.querySelector('[data-slot="tooltip-content"]')?.textContent,
		).toBe("Tip");
	});
});
