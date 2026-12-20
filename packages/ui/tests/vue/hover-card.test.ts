import * as React from "@senly/ui/react/hover-card";
import { createElement as r } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";

import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "../../src/vue/hover-card";
import {
	cleanup,
	find,
	mergePositioner,
	pointer,
	renderReact,
	renderVue,
	settle,
	snapshot,
} from "./overlay-helpers";

afterEach(cleanup);

describe("HoverCard parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.HoverCard,
				{ defaultOpen: true },
				r(React.HoverCardTrigger, { href: "/docs" }, "Docs"),
				r(React.HoverCardContent, null, "Preview"),
			),
		);
		const react = mergePositioner(
			snapshot(),
			"senly-popover__positioner",
			"hover-card-content",
		);
		cleanup();
		await renderVue(() =>
			h(HoverCard, { defaultOpen: true }, () => [
				h(HoverCardTrigger, { href: "/docs" }, () => "Docs"),
				h(HoverCardContent, null, () => "Preview"),
			]),
		);
		await vi.waitFor(() => expect(snapshot()).toEqual(react));
	});
});

describe("HoverCard behavior", () => {
	it("opens after hovering the trigger for the open delay", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				HoverCard,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(HoverCardTrigger, { href: "/docs", delay: 0 }, () => "Docs"),
					h(HoverCardContent, null, () => "Preview"),
				],
			),
		);
		pointer("pointerenter", find("[data-slot=hover-card-trigger]"));
		await new Promise((resolve) => setTimeout(resolve, 10));
		await settle();
		expect(open.value).toBe(true);
		expect(find("[data-slot=hover-card-content]")?.textContent).toBe("Preview");
	});

	it("waits for the trigger delay before opening and for closeDelay before closing", async () => {
		await renderVue(() =>
			h(HoverCard, null, () => [
				h(
					HoverCardTrigger,
					{ href: "/docs", delay: 60, closeDelay: 60 },
					() => "Docs",
				),
				h(HoverCardContent, null, () => "Preview"),
			]),
		);
		const trigger = find("[data-slot=hover-card-trigger]");
		pointer("pointerenter", trigger);
		await wait(20);
		expect(find("[data-slot=hover-card-content]")).toBeNull();
		await wait(80);
		expect(find("[data-slot=hover-card-content]")).not.toBeNull();
		trigger?.dispatchEvent(new FocusEvent("blur"));
		await wait(20);
		expect(trigger?.hasAttribute("data-popup-open")).toBe(true);
		await wait(80);
		expect(trigger?.hasAttribute("data-popup-open")).toBe(false);
	});
});

async function wait(ms: number): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
	await settle();
}
