import {
	Sidebar as ReactSidebar,
	SidebarContent as ReactSidebarContent,
	SidebarFooter as ReactSidebarFooter,
	SidebarGroup as ReactSidebarGroup,
	SidebarGroupLabel as ReactSidebarGroupLabel,
	SidebarHeader as ReactSidebarHeader,
	SidebarInset as ReactSidebarInset,
	SidebarMenu as ReactSidebarMenu,
	SidebarMenuButton as ReactSidebarMenuButton,
	SidebarMenuItem as ReactSidebarMenuItem,
	SidebarProvider as ReactSidebarProvider,
	SidebarSeparator as ReactSidebarSeparator,
	SidebarTrigger as ReactSidebarTrigger,
} from "@senly/ui/react/sidebar";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";

import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarSeparator,
	SidebarTrigger,
	useSidebar,
} from "../../src/vue/sidebar";
import { expectParity } from "./layout-harness";

describe("Sidebar", () => {
	it.each([
		["expanded", true, "offcanvas", undefined],
		["collapsed offcanvas", false, "offcanvas", undefined],
		["collapsed icon rail", false, "icon", "Customers"],
	] as const)(
		"matches the React DOM contract: %s",
		async (_name, open, collapsible, tooltip) => {
			await expectParity(
				createElement(
					ReactSidebarProvider,
					{ open, className: "consumer" },
					createElement(
						ReactSidebar,
						{ collapsible, side: "right" },
						createElement(ReactSidebarHeader, null, "Senly"),
						createElement(
							ReactSidebarContent,
							{ density: "compact" },
							createElement(
								ReactSidebarGroup,
								{ pinned: true },
								createElement(ReactSidebarGroupLabel, null, "Billing"),
								createElement(
									ReactSidebarMenu,
									null,
									createElement(
										ReactSidebarMenuItem,
										null,
										createElement(
											ReactSidebarMenuButton,
											{ isActive: true, tooltip },
											"Customers",
										),
									),
								),
							),
						),
						createElement(ReactSidebarSeparator),
						createElement(ReactSidebarFooter, null, "Footer"),
					),
					createElement(
						ReactSidebarInset,
						null,
						createElement(ReactSidebarTrigger),
					),
				),
				() =>
					h(SidebarProvider, { open, class: "consumer" }, () => [
						h(Sidebar, { collapsible, side: "right" }, () => [
							h(SidebarHeader, null, () => "Senly"),
							h(SidebarContent, { density: "compact" }, () =>
								h(SidebarGroup, { pinned: true }, () => [
									h(SidebarGroupLabel, null, () => "Billing"),
									h(SidebarMenu, null, () =>
										h(SidebarMenuItem, null, () =>
											h(
												SidebarMenuButton,
												{ isActive: true, tooltip },
												() => "Customers",
											),
										),
									),
								]),
							),
							h(SidebarSeparator),
							h(SidebarFooter, null, () => "Footer"),
						]),
						h(SidebarInset, null, () => h(SidebarTrigger)),
					]),
			);
		},
	);

	it("toggles an uncontrolled sidebar from the trigger and reports v-model", async () => {
		const changes: boolean[] = [];
		const wrapper = mount({
			render: () =>
				h(
					SidebarProvider,
					{ "onUpdate:open": (next: boolean) => changes.push(next) },
					() => [h(Sidebar, null, () => "Nav"), h(SidebarTrigger)],
				),
		});
		const aside = () => wrapper.get("aside");
		expect(aside().attributes("data-state")).toBe("expanded");
		await wrapper.get("button").trigger("click");
		expect(changes).toEqual([false]);
		expect(aside().attributes()).toMatchObject({
			"data-state": "collapsed",
			inert: "",
		});
	});

	it("follows a controlled open value", async () => {
		const open = ref(true);
		const wrapper = mount({
			render: () =>
				h(
					SidebarProvider,
					{
						open: open.value,
						"onUpdate:open": (next: boolean) => {
							open.value = next;
						},
					},
					() => [h(Sidebar), h(SidebarTrigger)],
				),
		});
		await wrapper.get("button").trigger("click");
		expect(open.value).toBe(false);
		expect(wrapper.get("aside").attributes("data-state")).toBe("collapsed");
	});

	it("renders the menu button as another element with as", () => {
		const wrapper = mount(SidebarMenuButton, {
			props: { as: "a" },
			attrs: { href: "/customers" },
			slots: { default: () => "Customers" },
		});
		expect(wrapper.element.tagName).toBe("A");
		expect(wrapper.attributes()).not.toHaveProperty("type");
		expect(wrapper.attributes("href")).toBe("/customers");
	});

	it("throws when useSidebar runs outside a provider", () => {
		const Consumer = defineComponent({
			setup() {
				useSidebar();
				return () => null;
			},
		});
		expect(() => mount(Consumer)).toThrow(
			"useSidebar must be used within a <SidebarProvider>",
		);
	});
});
