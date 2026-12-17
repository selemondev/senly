import * as React from "@senly/ui/react/dropdown-menu";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";

import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "../../src/vue/dropdown-menu";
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

const except = { "*": ["data-orientation", "aria-orientation"] };

describe("DropdownMenu parity", () => {
	it("matches the React DOM when open", async () => {
		await renderReact(
			r(
				React.DropdownMenu,
				{ defaultOpen: true },
				r(React.DropdownMenuTrigger, null, "Open"),
				r(
					React.DropdownMenuContent,
					null,
					r(
						React.DropdownMenuGroup,
						null,
						r(React.DropdownMenuLabel, null, "Account"),
						r(
							React.DropdownMenuItem,
							null,
							"Profile",
							r(React.DropdownMenuShortcut, null, "P"),
						),
						r(
							React.DropdownMenuItem,
							{ variant: "destructive", disabled: true },
							"Delete",
						),
					),
					r(React.DropdownMenuSeparator),
					r(React.DropdownMenuCheckboxItem, { checked: true }, "Bold"),
					r(
						React.DropdownMenuRadioGroup,
						{ value: "a" },
						r(React.DropdownMenuRadioItem, { value: "a" }, "A"),
						r(React.DropdownMenuRadioItem, { value: "b" }, "B"),
					),
				),
			),
		);
		const react = mergePositioner(
			snapshot(document.body, except),
			"senly-menu__positioner",
			"dropdown-menu-content",
		);
		cleanup();
		await renderVue(() =>
			h(DropdownMenu, { defaultOpen: true }, () => [
				h(DropdownMenuTrigger, null, () => "Open"),
				h(DropdownMenuContent, null, () => [
					h(DropdownMenuGroup, null, () => [
						h(DropdownMenuLabel, null, () => "Account"),
						h(DropdownMenuItem, null, () => [
							"Profile",
							h(DropdownMenuShortcut, null, () => "P"),
						]),
						h(
							DropdownMenuItem,
							{ variant: "destructive", disabled: true },
							() => "Delete",
						),
					]),
					h(DropdownMenuSeparator),
					h(DropdownMenuCheckboxItem, { modelValue: true }, () => "Bold"),
					h(DropdownMenuRadioGroup, { modelValue: "a" }, () => [
						h(DropdownMenuRadioItem, { value: "a" }, () => "A"),
						h(DropdownMenuRadioItem, { value: "b" }, () => "B"),
					]),
				]),
			]),
		);
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("DropdownMenu behavior", () => {
	it("opens from the trigger, selects an item and closes", async () => {
		const open = ref(false);
		const picked: string[] = [];
		await renderVue(() =>
			h(
				DropdownMenu,
				{
					open: open.value,
					"onUpdate:open": (next: boolean) => {
						open.value = next;
					},
				},
				() => [
					h(DropdownMenuTrigger, null, () => "Open"),
					h(DropdownMenuContent, null, () => [
						h(
							DropdownMenuItem,
							{ onSelect: () => picked.push("profile") },
							() => "Profile",
						),
					]),
				],
			),
		);
		find("[data-slot=dropdown-menu-trigger]")?.click();
		await settle();
		expect(open.value).toBe(true);
		find("[data-slot=dropdown-menu-item]")?.click();
		await settle();
		expect(picked).toEqual(["profile"]);
		expect(open.value).toBe(false);
	});

	it("toggles a checkbox item through v-model and closes on Escape", async () => {
		const bold = ref(false);
		await renderVue(() =>
			h(DropdownMenu, { defaultOpen: true }, () => [
				h(DropdownMenuTrigger, null, () => "Open"),
				h(DropdownMenuContent, null, () => [
					h(
						DropdownMenuCheckboxItem,
						{
							modelValue: bold.value,
							"onUpdate:modelValue": (next: boolean) => {
								bold.value = next;
							},
						},
						() => "Bold",
					),
				]),
			]),
		);
		const item = find("[data-slot=dropdown-menu-checkbox-item]");
		expect(item?.hasAttribute("data-unchecked")).toBe(true);
		item?.click();
		await settle();
		expect(bold.value).toBe(true);
		cleanup();
		await renderVue(() =>
			h(DropdownMenu, { defaultOpen: true }, () => [
				h(DropdownMenuTrigger, null, () => "Open"),
				h(DropdownMenuContent, null, () => [
					h(DropdownMenuItem, null, () => "Profile"),
				]),
			]),
		);
		key(find("[data-slot=dropdown-menu-content]"), "Escape");
		await settle();
		await settle();
		expect(find("[data-slot=dropdown-menu-content]")).toBeNull();
	});
});
