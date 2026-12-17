import * as React from "@senly/ui/react/alert-dialog";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "../../src/vue/alert-dialog";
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

const except = { "alert-dialog-content": ["role"] };

describe("AlertDialog parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.AlertDialog,
				{ defaultOpen: true },
				r(React.AlertDialogTrigger, null, "Open"),
				r(
					React.AlertDialogContent,
					null,
					r(
						React.AlertDialogHeader,
						null,
						r(React.AlertDialogTitle, null, "Title"),
						r(React.AlertDialogDescription, null, "Body"),
					),
					r(
						React.AlertDialogFooter,
						null,
						r(React.AlertDialogClose, null, "Done"),
					),
				),
			),
		);
		const react = snapshot(document.body, except);
		cleanup();
		await renderVue(() =>
			h(AlertDialog, { defaultOpen: true }, () => [
				h(AlertDialogTrigger, null, () => "Open"),
				h(AlertDialogContent, null, () => [
					h(AlertDialogHeader, null, () => [
						h(AlertDialogTitle, null, () => "Title"),
						h(AlertDialogDescription, null, () => "Body"),
					]),
					h(AlertDialogFooter, null, () =>
						h(AlertDialogClose, null, () => "Done"),
					),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("AlertDialog behavior", () => {
	it("opens from the trigger, closes from AlertDialogClose and syncs v-model", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				AlertDialog,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(AlertDialogTrigger, null, () => "Open"),
					h(AlertDialogContent, null, () => [
						h(AlertDialogTitle, null, () => "Title"),
						h(AlertDialogDescription, null, () => "Body"),
						h(AlertDialogClose, null, () => "Done"),
					]),
				],
			),
		);
		find("[data-slot=alert-dialog-trigger]")?.click();
		await settle();
		expect(open.value).toBe(true);
		expect(
			find("[data-slot=alert-dialog-content]")?.hasAttribute("data-open"),
		).toBe(true);
		find("button[data-slot=alert-dialog-close]:not([aria-label])")?.click();
		await settle();
		expect(open.value).toBe(false);
	});

	it("stays open on an outside press and exposes role alertdialog", async () => {
		await renderVue(() =>
			h(AlertDialog, { defaultOpen: true }, () =>
				h(AlertDialogContent, null, () => [
					h(AlertDialogTitle, null, () => "Delete?"),
					h(AlertDialogDescription, null, () => "This cannot be undone."),
				]),
			),
		);
		const content = find("[data-slot=alert-dialog-content]");
		expect(content?.getAttribute("role")).toBe("alertdialog");
		find("[data-slot=alert-dialog-backdrop]")?.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
		);
		await settle();
		expect(find("[data-slot=alert-dialog-content]")).not.toBeNull();
	});
});
