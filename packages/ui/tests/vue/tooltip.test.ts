import * as React from "@senly/ui/react/tooltip";
import { createElement as r } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";

import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../src/vue/tooltip";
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

describe("Tooltip parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.TooltipProvider,
				null,
				r(
					React.Tooltip,
					{ defaultOpen: true },
					r(React.TooltipTrigger, null, "Save"),
					r(React.TooltipContent, null, "Save changes"),
				),
			),
		);
		const react = mergePositioner(
			snapshot(),
			"senly-tooltip__positioner",
			"tooltip-content",
		);
		cleanup();
		await renderVue(() =>
			h(TooltipProvider, null, () =>
				h(Tooltip, { defaultOpen: true }, () => [
					h(TooltipTrigger, null, () => "Save"),
					h(TooltipContent, null, () => "Save changes"),
				]),
			),
		);
		await vi.waitFor(() => expect(snapshot()).toEqual(react));
	});
});

describe("Tooltip behavior", () => {
	it("works without a provider, opens on focus and closes on Escape", async () => {
		const open = ref(false);
		await renderVue(() =>
			h(
				Tooltip,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(TooltipTrigger, null, () => "Save"),
					h(TooltipContent, { side: "right" }, () => "Save changes"),
				],
			),
		);
		const trigger = find("[data-slot=tooltip-trigger]");
		trigger?.dispatchEvent(new FocusEvent("focus"));
		await settle();
		expect(open.value).toBe(true);
		expect(trigger?.hasAttribute("data-popup-open")).toBe(true);
		expect(find("[data-slot=tooltip-content]")?.getAttribute("data-side")).toBe(
			"right",
		);
		key(trigger, "Escape");
		await settle();
		expect(open.value).toBe(false);
	});

	it("uses Base UI's 600ms open delay when no provider is mounted", async () => {
		await renderVue(() =>
			h(Tooltip, null, () => [
				h(TooltipTrigger, null, () => "Save"),
				h(TooltipContent, null, () => "Save changes"),
			]),
		);
		const trigger = find("[data-slot=tooltip-trigger]");
		trigger?.dispatchEvent(
			new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
		);
		await new Promise((resolve) => setTimeout(resolve, 450));
		await settle();
		expect(trigger?.hasAttribute("data-popup-open")).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 250));
		await settle();
		expect(trigger?.hasAttribute("data-popup-open")).toBe(true);
	});
});
