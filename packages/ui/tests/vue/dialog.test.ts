import * as React from "@senly/ui/react/dialog";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "../../src/vue/dialog";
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

const except = { "dialog-content": ["role"] };

describe("Dialog parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.Dialog,
				{ defaultOpen: true },
				r(React.DialogTrigger, null, "Open"),
				r(
					React.DialogContent,
					null,
					r(
						React.DialogHeader,
						null,
						r(React.DialogTitle, null, "Title"),
						r(React.DialogDescription, null, "Body"),
					),
					r(React.DialogFooter, null, r(React.DialogClose, null, "Done")),
				),
			),
		);
		const react = snapshot(document.body, except);
		cleanup();
		await renderVue(() =>
			h(Dialog, { defaultOpen: true }, () => [
				h(DialogTrigger, null, () => "Open"),
				h(DialogContent, null, () => [
					h(DialogHeader, null, () => [
						h(DialogTitle, null, () => "Title"),
						h(DialogDescription, null, () => "Body"),
					]),
					h(DialogFooter, null, () => h(DialogClose, null, () => "Done")),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(react);
		expect(find("[data-slot=dialog-content]")?.getAttribute("role")).toBe(
			"dialog",
		);
	});
});

describe("Dialog behavior", () => {
	it("opens from the trigger, closes on Escape and syncs v-model", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				Dialog,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(DialogTrigger, null, () => "Open"),
					h(DialogContent, null, () => h(DialogTitle, null, () => "Title")),
				],
			),
		);
		find("[data-slot=dialog-trigger]")?.click();
		await settle();
		expect(open.value).toBe(true);
		expect(
			find("[data-slot=dialog-trigger]")?.hasAttribute("data-popup-open"),
		).toBe(true);
		const content = find("[data-slot=dialog-content]");
		expect(content?.hasAttribute("data-open")).toBe(true);
		key(content, "Escape");
		await settle();
		expect(open.value).toBe(false);
	});

	it("closes from the built-in close button and hides it with showClose false", async () => {
		await renderVue(() =>
			h(Dialog, { defaultOpen: true }, () =>
				h(DialogContent, null, () => h(DialogTitle, null, () => "Title")),
			),
		);
		find(".senly-dialog__close")?.click();
		await settle();
		await settle();
		expect(find("[data-slot=dialog-content]")).toBeNull();
		cleanup();
		await renderVue(() =>
			h(Dialog, { defaultOpen: true }, () =>
				h(DialogContent, { showClose: false }, () =>
					h(DialogTitle, null, () => "Title"),
				),
			),
		);
		expect(find(".senly-dialog__close")).toBeNull();
	});
});
