import * as React from "@senly/ui/react/sheet";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "../../src/vue/sheet";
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

const except = { "sheet-content": ["role"] };

describe("Sheet parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.Sheet,
				{ defaultOpen: true },
				r(React.SheetTrigger, null, "Open"),
				r(
					React.SheetContent,
					{ side: "left" },
					r(
						React.SheetHeader,
						null,
						r(React.SheetTitle, null, "Title"),
						r(React.SheetDescription, null, "Body"),
					),
					r(React.SheetFooter, null, r(React.SheetClose, null, "Done")),
				),
			),
		);
		const react = snapshot(document.body, except);
		cleanup();
		await renderVue(() =>
			h(Sheet, { defaultOpen: true }, () => [
				h(SheetTrigger, null, () => "Open"),
				h(SheetContent, { side: "left" }, () => [
					h(SheetHeader, null, () => [
						h(SheetTitle, null, () => "Title"),
						h(SheetDescription, null, () => "Body"),
					]),
					h(SheetFooter, null, () => h(SheetClose, null, () => "Done")),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("Sheet behavior", () => {
	it("opens from the trigger, closes from SheetClose and syncs v-model", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				Sheet,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(SheetTrigger, null, () => "Open"),
					h(SheetContent, null, () => [
						h(SheetTitle, null, () => "Title"),
						h(SheetDescription, null, () => "Body"),
						h(SheetClose, null, () => "Done"),
					]),
				],
			),
		);
		find("[data-slot=sheet-trigger]")?.click();
		await settle();
		expect(open.value).toBe(true);
		expect(find("[data-slot=sheet-content]")?.hasAttribute("data-open")).toBe(
			true,
		);
		find("button[data-slot=sheet-close]:not([aria-label])")?.click();
		await settle();
		expect(open.value).toBe(false);
	});

	it("closes on Escape", async () => {
		await renderVue(() =>
			h(Sheet, { defaultOpen: true }, () =>
				h(SheetContent, null, () => [
					h(SheetTitle, null, () => "Title"),
					h(SheetDescription, null, () => "Body"),
				]),
			),
		);
		key(find("[data-slot=sheet-content]"), "Escape");
		await settle();
		await settle();
		expect(find("[data-slot=sheet-content]")).toBeNull();
	});
});
