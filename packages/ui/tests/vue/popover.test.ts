import * as React from "@senly/ui/react/popover";
import { createElement as r } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";

import {
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
} from "../../src/vue/popover";
import {
	cleanup,
	find,
	key,
	mergePositioner,
	renderReact,
	renderVue,
	settle,
	snapshot,
} from "./overlay-helpers";

afterEach(cleanup);

describe("Popover parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.Popover,
				{ defaultOpen: true },
				r(React.PopoverTrigger, null, "Open"),
				r(
					React.PopoverContent,
					null,
					r(React.PopoverTitle, null, "Title"),
					r(React.PopoverDescription, null, "Body"),
					r(React.PopoverClose, null, "Done"),
				),
			),
		);
		const react = mergePositioner(
			snapshot(),
			"senly-popover__positioner",
			"popover-content",
		);
		cleanup();
		await renderVue(() =>
			h(Popover, { defaultOpen: true }, () => [
				h(PopoverTrigger, null, () => "Open"),
				h(PopoverContent, null, () => [
					h(PopoverTitle, null, () => "Title"),
					h(PopoverDescription, null, () => "Body"),
					h(PopoverClose, null, () => "Done"),
				]),
			]),
		);
		await vi.waitFor(() => expect(snapshot()).toEqual(react));
	});
});

describe("Popover behavior", () => {
	it("opens from the trigger, labels the dialog and closes on Escape", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				Popover,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(PopoverTrigger, null, () => "Open"),
					h(PopoverContent, null, () => [
						h(PopoverTitle, null, () => "Title"),
						h(PopoverDescription, null, () => "Body"),
					]),
				],
			),
		);
		find("[data-slot=popover-trigger]")?.click();
		await settle();
		expect(open.value).toBe(true);
		const content = find("[data-slot=popover-content]");
		const title = find("[data-slot=popover-title]");
		const description = find("[data-slot=popover-description]");
		expect(content?.getAttribute("aria-labelledby")).toBe(title?.id);
		expect(content?.getAttribute("aria-describedby")).toBe(description?.id);
		key(content, "Escape");
		await settle();
		expect(open.value).toBe(false);
	});

	it("closes from PopoverClose", async () => {
		await renderVue(() =>
			h(Popover, { defaultOpen: true }, () => [
				h(PopoverTrigger, null, () => "Open"),
				h(PopoverContent, null, () => h(PopoverClose, null, () => "Done")),
			]),
		);
		find("[data-slot=popover-close]")?.click();
		await settle();
		await settle();
		expect(find("[data-slot=popover-content]")).toBeNull();
	});
});
