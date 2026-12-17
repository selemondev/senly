import * as React from "@senly/ui/react/context-menu";
import { createElement as r } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
} from "../../src/vue/context-menu";
import {
	cleanup,
	find,
	mergePositioner,
	renderReact,
	renderVue,
	settle,
	snapshot,
} from "./overlay-helpers";

afterEach(cleanup);

const except = {
	"*": ["data-orientation", "aria-orientation"],
	"context-menu-content": ["data-side"],
};

function rightClick(target: Element | null) {
	target?.dispatchEvent(
		new MouseEvent("contextmenu", {
			bubbles: true,
			cancelable: true,
			clientX: 10,
			clientY: 10,
		}),
	);
}

describe("ContextMenu", () => {
	it("matches the React DOM after a right click", async () => {
		await renderReact(
			r(
				React.ContextMenu,
				null,
				r(React.ContextMenuTrigger, null, "Area"),
				r(
					React.ContextMenuContent,
					null,
					r(
						React.ContextMenuGroup,
						null,
						r(React.ContextMenuLabel, null, "Edit"),
						r(
							React.ContextMenuItem,
							null,
							"Copy",
							r(React.ContextMenuShortcut, null, "C"),
						),
					),
					r(React.ContextMenuSeparator),
					r(React.ContextMenuItem, { variant: "destructive" }, "Delete"),
				),
			),
		);
		const { act } = await import("react");
		await act(async () => rightClick(find("[data-slot=context-menu-trigger]")));
		await act(settle);
		const react = mergePositioner(
			snapshot(document.body, except),
			"senly-menu__positioner",
			"context-menu-content",
		);
		cleanup();
		await renderVue(() =>
			h(ContextMenu, null, () => [
				h(ContextMenuTrigger, null, () => "Area"),
				h(ContextMenuContent, null, () => [
					h(ContextMenuGroup, null, () => [
						h(ContextMenuLabel, null, () => "Edit"),
						h(ContextMenuItem, null, () => [
							"Copy",
							h(ContextMenuShortcut, null, () => "C"),
						]),
					]),
					h(ContextMenuSeparator),
					h(ContextMenuItem, { variant: "destructive" }, () => "Delete"),
				]),
			]),
		);
		expect(find("[data-slot=context-menu-content]")).toBeNull();
		rightClick(find("[data-slot=context-menu-trigger]"));
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});

	it("runs the item action and closes", async () => {
		const picked: string[] = [];
		await renderVue(() =>
			h(ContextMenu, null, () => [
				h(ContextMenuTrigger, null, () => "Area"),
				h(ContextMenuContent, null, () =>
					h(
						ContextMenuItem,
						{ onSelect: () => picked.push("copy") },
						() => "Copy",
					),
				),
			]),
		);
		rightClick(find("[data-slot=context-menu-trigger]"));
		await settle();
		find("[data-slot=context-menu-item]")?.click();
		await settle();
		await settle();
		expect(picked).toEqual(["copy"]);
		expect(find("[data-slot=context-menu-content]")).toBeNull();
	});
});
