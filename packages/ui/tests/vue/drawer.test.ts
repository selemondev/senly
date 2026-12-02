import * as React from "@senly/ui/react/drawer";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from "../../src/vue/drawer";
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

const except = { "drawer-content": ["role"] };

describe("Drawer parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.Drawer,
				{ defaultOpen: true },
				r(React.DrawerTrigger, null, "Open"),
				r(
					React.DrawerContent,
					null,
					r(
						React.DrawerHeader,
						null,
						r(React.DrawerTitle, null, "Title"),
						r(React.DrawerDescription, null, "Body"),
					),
					r(React.DrawerFooter, null, r(React.DrawerClose, null, "Done")),
				),
			),
		);
		const react = snapshot(document.body, except);
		cleanup();
		await renderVue(() =>
			h(Drawer, { defaultOpen: true }, () => [
				h(DrawerTrigger, null, () => "Open"),
				h(DrawerContent, null, () => [
					h(DrawerHeader, null, () => [
						h(DrawerTitle, null, () => "Title"),
						h(DrawerDescription, null, () => "Body"),
					]),
					h(DrawerFooter, null, () => h(DrawerClose, null, () => "Done")),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("Drawer behavior", () => {
	it("opens from the trigger, closes from DrawerClose and syncs v-model", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				Drawer,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(DrawerTrigger, null, () => "Open"),
					h(DrawerContent, null, () => [
						h(DrawerTitle, null, () => "Title"),
						h(DrawerDescription, null, () => "Body"),
						h(DrawerClose, null, () => "Done"),
					]),
				],
			),
		);
		find("[data-slot=drawer-trigger]")?.click();
		await settle();
		expect(open.value).toBe(true);
		expect(find("[data-slot=drawer-content]")?.hasAttribute("data-open")).toBe(
			true,
		);
		find("button[data-slot=drawer-close]:not([aria-label])")?.click();
		await settle();
		expect(open.value).toBe(false);
	});

	it("closes on Escape", async () => {
		await renderVue(() =>
			h(Drawer, { defaultOpen: true }, () =>
				h(DrawerContent, null, () => [
					h(DrawerTitle, null, () => "Title"),
					h(DrawerDescription, null, () => "Body"),
				]),
			),
		);
		key(find("[data-slot=drawer-content]"), "Escape");
		await settle();
		await settle();
		expect(find("[data-slot=drawer-content]")).toBeNull();
	});
});
