import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Sidebar,
	SidebarContent,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarTrigger,
} from "../src/sidebar";

describe("Sidebar", () => {
	it("composes a provider, sidebar, and menu with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<SidebarProvider>
				<Sidebar className="consumer-class">
					<SidebarContent>
						<SidebarMenu>
							<SidebarMenuItem>
								<SidebarMenuButton isActive>Dashboard</SidebarMenuButton>
							</SidebarMenuItem>
						</SidebarMenu>
					</SidebarContent>
				</Sidebar>
				<SidebarTrigger />
			</SidebarProvider>,
		);

		expect(markup).toContain('data-slot="sidebar-provider"');
		expect(markup).toContain('data-slot="sidebar"');
		expect(markup).toContain('data-slot="sidebar-menu-button"');
		expect(markup).toContain('data-state="expanded"');
		expect(markup).toContain('data-active="true"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Dashboard");
	});

	it.each([
		[false, true],
		[true, false],
	])("with open=%s renders the aside inert=%s", (open, inert) => {
		const aside =
			renderToStaticMarkup(
				<SidebarProvider open={open}>
					<Sidebar>
						<a href="/customers">Customers</a>
					</Sidebar>
				</SidebarProvider>,
			).match(/<aside[^>]*>/)?.[0] ?? "";
		expect(/\sinert[\s=>]/.test(aside)).toBe(inert);
	});
});
