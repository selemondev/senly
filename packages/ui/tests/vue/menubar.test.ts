import * as React from "@senly/ui/react/menubar";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	Menubar,
	MenubarContent,
	MenubarGroup,
	MenubarItem,
	MenubarLabel,
	MenubarMenu,
	MenubarSeparator,
	MenubarShortcut,
	MenubarTrigger,
} from "../../src/vue/menubar";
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

const except = {
	"*": ["data-orientation", "aria-orientation"],
	menubar: ["role"],
};

describe("Menubar parity", () => {
	it("matches the React DOM when closed", async () => {
		await renderReact(
			r(
				React.Menubar,
				null,
				r(
					React.MenubarMenu,
					null,
					r(React.MenubarTrigger, null, "File"),
					r(React.MenubarContent, null, r(React.MenubarItem, null, "New")),
				),
				r(
					React.MenubarMenu,
					null,
					r(React.MenubarTrigger, null, "Edit"),
					r(React.MenubarContent, null, r(React.MenubarItem, null, "Undo")),
				),
			),
		);
		const react = snapshot(document.body, except);
		cleanup();
		await renderVue(() =>
			h(Menubar, null, () => [
				h(MenubarMenu, { value: "file" }, () => [
					h(MenubarTrigger, null, () => "File"),
					h(MenubarContent, null, () => h(MenubarItem, null, () => "New")),
				]),
				h(MenubarMenu, { value: "edit" }, () => [
					h(MenubarTrigger, null, () => "Edit"),
					h(MenubarContent, null, () => h(MenubarItem, null, () => "Undo")),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("Menubar behavior", () => {
	it("opens a menu, marks its trigger and moves to the next menu with ArrowRight", async () => {
		const value = ref("");
		await renderVue(() =>
			h(
				Menubar,
				{
					modelValue: value.value,
					"onUpdate:modelValue": (next: string) => {
						value.value = next;
					},
				},
				() => [
					h(MenubarMenu, { value: "file" }, () => [
						h(MenubarTrigger, null, () => "File"),
						h(MenubarContent, null, () => [
							h(MenubarLabel, null, () => "Recent"),
							h(MenubarGroup, null, () =>
								h(MenubarItem, null, () => [
									"New",
									h(MenubarShortcut, null, () => "N"),
								]),
							),
							h(MenubarSeparator),
							h(MenubarItem, { variant: "destructive" }, () => "Quit"),
						]),
					]),
					h(MenubarMenu, { value: "edit" }, () => [
						h(MenubarTrigger, null, () => "Edit"),
						h(MenubarContent, null, () => h(MenubarItem, null, () => "Undo")),
					]),
				],
			),
		);
		const [file] = document.querySelectorAll("[data-slot=menubar-trigger]");
		file?.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
		);
		await settle();
		expect(value.value).toBe("file");
		expect(file?.hasAttribute("data-popup-open")).toBe(true);
		const content = find("[data-slot=menubar-content]");
		expect(content?.hasAttribute("data-open")).toBe(true);
		expect(find("[data-variant=destructive]")?.className).toContain(
			"senly-menu__item--destructive",
		);
		key(find("[data-slot=menubar-item]"), "ArrowRight");
		await settle();
		expect(value.value).toBe("edit");
	});
});
