import * as React from "@senly/ui/react/navigation-menu";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	NavigationMenu,
	NavigationMenuContent,
	NavigationMenuItem,
	NavigationMenuLink,
	NavigationMenuList,
	NavigationMenuTrigger,
} from "../../src/vue/navigation-menu";
import {
	cleanup,
	find,
	key,
	renderReact,
	renderVue,
	settle,
	snapshot,
} from "./overlay-helpers";

afterEach(cleanup);

const except = { "*": ["data-orientation", "aria-orientation"] };

describe("NavigationMenu parity", () => {
	it("matches the React DOM when closed", async () => {
		await renderReact(
			r(
				React.NavigationMenu,
				null,
				r(
					React.NavigationMenuList,
					null,
					r(
						React.NavigationMenuItem,
						null,
						r(React.NavigationMenuTrigger, null, "Products"),
						r(
							React.NavigationMenuContent,
							null,
							r(React.NavigationMenuLink, { href: "/a" }, "A"),
						),
					),
					r(
						React.NavigationMenuItem,
						null,
						r(React.NavigationMenuLink, { href: "/docs" }, "Docs"),
					),
				),
			),
		);
		const react = snapshot(document.body, except);
		cleanup();
		await renderVue(() =>
			h(NavigationMenu, null, () =>
				h(NavigationMenuList, null, () => [
					h(NavigationMenuItem, null, () => [
						h(NavigationMenuTrigger, null, () => "Products"),
						h(NavigationMenuContent, null, () =>
							h(NavigationMenuLink, { href: "/a" }, () => "A"),
						),
					]),
					h(NavigationMenuItem, null, () =>
						h(NavigationMenuLink, { href: "/docs" }, () => "Docs"),
					),
				]),
			),
		);
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("NavigationMenu behavior", () => {
	it("opens content in the portaled popup on click and closes on Escape", async () => {
		const value = ref("");
		await renderVue(() =>
			h(
				NavigationMenu,
				{
					modelValue: value.value,
					"onUpdate:modelValue": (next: string) => {
						value.value = next;
					},
				},
				() =>
					h(NavigationMenuList, null, () =>
						h(NavigationMenuItem, { value: "products" }, () => [
							h(NavigationMenuTrigger, null, () => "Products"),
							h(NavigationMenuContent, null, () =>
								h(NavigationMenuLink, { href: "/a" }, () => "A"),
							),
						]),
					),
			),
		);
		const trigger = find("[data-slot=navigation-menu-trigger]");
		trigger?.click();
		await settle();
		await settle();
		expect(value.value).toBe("products");
		expect(trigger?.hasAttribute("data-popup-open")).toBe(true);
		const popup = find(".senly-nav-menu__popup");
		expect(popup?.hasAttribute("data-open")).toBe(true);
		expect(
			popup?.querySelector("[data-slot=navigation-menu-link]")?.textContent,
		).toBe("A");
		key(trigger, "Escape");
		await settle();
		expect(value.value).toBe("");
	});
});
