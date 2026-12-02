import {
	HoverCard as ReactHoverCard,
	HoverCardContent as ReactHoverCardContent,
	HoverCardTrigger as ReactHoverCardTrigger,
} from "@senly/ui/react/hover-card";
import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/hover-card-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

describe("HoverCard", () => {
	it("matches the React DOM contract when open", async () => {
		const react = await reactSnapshot(
			createElement(
				ReactHoverCard,
				{ defaultOpen: true },
				createElement(ReactHoverCardTrigger, { href: "#profile" }, "Profile"),
				createElement(ReactHoverCardContent, null, "Body"),
			),
		);
		render(Fixture, { open: true });
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("opens when the pointer enters the link and closes on Escape", async () => {
		render(Fixture);
		const link = screen.getByRole("link", { name: "Profile" });

		await fireEvent.pointerEnter(link, { pointerType: "mouse" });
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("true");
		expect(link.hasAttribute("data-popup-open")).toBe(true);
		expect(
			document.querySelector('[data-slot="hover-card-content"]')?.textContent,
		).toBe("Body");

		await userEvent.keyboard("{Escape}");
		await settle();
		expect(screen.getByTestId("open").textContent).toBe("false");
	});
});
