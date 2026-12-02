import * as React from "@senly/ui/react/sidebar";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import SidebarFixture from "./fixtures/sidebar-fixture.svelte";
import SidebarHookFixture from "./fixtures/sidebar-hook-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

function reactSidebar(open: boolean, collapsible: "offcanvas" | "icon") {
	return h(
		React.SidebarProvider,
		{ open },
		h(
			React.Sidebar,
			{ collapsible, className: "consumer-class" },
			h(React.SidebarHeader, null, "Acme"),
			h(
				React.SidebarContent,
				{ density: "compact" },
				h(
					React.SidebarGroup,
					{ pinned: true },
					h(React.SidebarGroupLabel, null, "Main"),
					h(
						React.SidebarMenu,
						null,
						h(
							React.SidebarMenuItem,
							null,
							h(
								React.SidebarMenuButton,
								{ isActive: true, tooltip: "Customers" },
								"Customers",
							),
						),
						h(
							React.SidebarMenuItem,
							null,
							h(
								React.SidebarMenuButton,
								{ render: h("a", { href: "/invoices" }) },
								"Invoices",
							),
						),
					),
				),
				h(React.SidebarSeparator),
			),
			h(React.SidebarFooter, null, "Footer"),
		),
		h(React.SidebarInset, null, h(React.SidebarTrigger)),
	);
}

describe("Sidebar", () => {
	it.each([
		[true, "offcanvas"],
		[false, "offcanvas"],
		[false, "icon"],
	] as const)(
		"matches the React DOM contract with open=%s collapsible=%s",
		async (open, collapsible) => {
			const react = await renderReact(reactSidebar(open, collapsible));
			const { container } = render(SidebarFixture, { open, collapsible });
			await tick();
			const except = { "*": ["data-state"] };

			expect(snapshot(container, except)).toEqual(snapshot(react, except));
			expect(
				container
					.querySelector("[data-slot=sidebar]")
					?.getAttribute("data-state"),
			).toBe(
				react.querySelector("[data-slot=sidebar]")?.getAttribute("data-state"),
			);
		},
	);

	it("toggles open state from the trigger", async () => {
		const onOpenChange = vi.fn();
		const { container } = render(SidebarFixture, { onOpenChange });
		const aside = container.querySelector("aside");

		await userEvent.click(
			screen.getByRole("button", { name: "Toggle sidebar" }),
		);
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(aside?.dataset.state).toBe("collapsed");
		expect(aside?.hasAttribute("inert")).toBe(true);
		expect(
			container
				.querySelector("[data-slot=sidebar-provider]")
				?.getAttribute("data-state"),
		).toBe("collapsed");

		await userEvent.click(
			screen.getByRole("button", { name: "Toggle sidebar" }),
		);
		expect(aside?.dataset.state).toBe("expanded");
		expect(aside?.hasAttribute("inert")).toBe(false);
	});

	it("names icon-only rows after their tooltip while collapsed to icons", () => {
		render(SidebarFixture, { open: false, collapsible: "icon" });

		const button = screen.getByRole("button", { name: "Customers" });
		expect(button.getAttribute("aria-label")).toBe("Customers");
		expect(button.dataset.slot).toBe("sidebar-menu-button");
		expect(button.closest("aside")?.hasAttribute("inert")).toBe(false);
	});

	it("renders a custom element through the child snippet", () => {
		render(SidebarFixture);
		const link = screen.getByRole("link", { name: "Invoices" });

		expect(link.getAttribute("href")).toBe("/invoices");
		expect(link.className).toBe("senly-sidebar__menu-button");
		expect(link.hasAttribute("type")).toBe(false);
	});

	it("throws when useSidebar runs outside a provider", () => {
		expect(() => render(SidebarHookFixture)).toThrow(
			"useSidebar must be used within a <SidebarProvider>",
		);
	});
});
