import {
	NavigationMenu as ReactNavigationMenu,
	NavigationMenuContent as ReactNavigationMenuContent,
	NavigationMenuItem as ReactNavigationMenuItem,
	NavigationMenuLink as ReactNavigationMenuLink,
	NavigationMenuList as ReactNavigationMenuList,
	NavigationMenuTrigger as ReactNavigationMenuTrigger,
} from "@senly/ui/react/navigation-menu";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/navigation-menu-fixture.svelte";
import { reactSnapshot, settle, snapshot } from "./overlay-parity.js";

function reactTree(value: string | null) {
	return createElement(
		ReactNavigationMenu,
		{ defaultValue: value },
		createElement(
			ReactNavigationMenuList,
			null,
			createElement(
				ReactNavigationMenuItem,
				{ value: "a" },
				createElement(ReactNavigationMenuTrigger, null, "Prod"),
				createElement(
					ReactNavigationMenuContent,
					null,
					createElement(ReactNavigationMenuLink, { href: "#a" }, "A"),
				),
			),
			createElement(
				ReactNavigationMenuItem,
				null,
				createElement(ReactNavigationMenuLink, { href: "#b" }, "B"),
			),
		),
	);
}

describe("NavigationMenu", () => {
	it("matches the React DOM contract when closed", async () => {
		const react = await reactSnapshot(reactTree(null));
		render(Fixture);
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("matches the React DOM contract when open", async () => {
		const react = await reactSnapshot(reactTree("a"));
		render(Fixture, { value: "a" });
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("opens the content in the popup from its trigger and closes on Escape", async () => {
		render(Fixture);
		const trigger = screen.getByRole("button", { name: "Prod" });

		trigger.focus();
		await userEvent.keyboard("{Enter}");
		await settle();
		expect(screen.getByTestId("value").textContent).toBe("a");
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		const link = screen.getByRole("link", { name: "A" });
		expect(link.closest(".senly-nav-menu__viewport")).not.toBeNull();

		await userEvent.keyboard("{Escape}");
		await settle();
		expect(screen.getByTestId("value").textContent).toBe("");
		expect(trigger.hasAttribute("data-popup-open")).toBe(false);
	});
});
