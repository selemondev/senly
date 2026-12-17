import * as React from "@senly/ui/react/resizable";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ResizableFixture from "./fixtures/resizable-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const except = { "*": ["aria-valuenow", "aria-valuemin", "aria-valuemax"] };

function reactGroup(orientation: "horizontal" | "vertical") {
	return h(
		React.ResizablePanelGroup,
		{ orientation },
		h(React.ResizablePanel, { defaultSize: "50%" }, "A"),
		h(React.ResizableHandle, { withHandle: true }),
		h(React.ResizablePanel, null, "B"),
	);
}

describe("Resizable", () => {
	it.each(["horizontal", "vertical"] as const)(
		"matches the React DOM contract (%s)",
		async (orientation) => {
			const react = await renderReact(reactGroup(orientation));
			const { container } = render(ResizableFixture, { orientation });
			await tick();

			expect(snapshot(container, except)).toEqual(snapshot(react, except));
		},
	);

	it("resizes the panels from the keyboard", async () => {
		const onLayoutChange = vi.fn();
		render(ResizableFixture, { onLayoutChange });
		const handle = screen.getByRole("separator");
		expect(handle.getAttribute("aria-valuenow")).toBe("50");

		handle.focus();
		await userEvent.keyboard("{ArrowRight}");

		expect(Number(handle.getAttribute("aria-valuenow"))).toBeGreaterThan(50);
		expect(onLayoutChange).toHaveBeenLastCalledWith([
			expect.any(Number),
			expect.any(Number),
		]);
	});

	describe("size units", () => {
		const descriptor = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			"clientWidth",
		);

		beforeEach(() => {
			Object.defineProperty(HTMLElement.prototype, "clientWidth", {
				configurable: true,
				get(this: HTMLElement) {
					return this.hasAttribute("data-pane-group") ? 400 : 0;
				},
			});
		});

		afterEach(() => {
			if (descriptor)
				Object.defineProperty(HTMLElement.prototype, "clientWidth", descriptor);
		});

		it.each<[string, number | string, number]>([
			["a number as pixels", 100, 25],
			["a px string as pixels", "300px", 75],
			["a unitless string as percent", "30", 30],
			["a percent string as percent", "60%", 60],
		])("reads %s", async (_name, firstSize, percent) => {
			const onLayoutChange = vi.fn();
			render(ResizableFixture, { firstSize, onLayoutChange });
			await tick();

			expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe(
				String(percent),
			);
			expect(onLayoutChange).toHaveBeenLastCalledWith([percent, 100 - percent]);
		});

		it("keeps a pixel minimum while resizing from the keyboard", async () => {
			render(ResizableFixture, { firstSize: 120, firstMinSize: 100 });
			await tick();
			const handle = screen.getByRole("separator");
			expect(handle.getAttribute("aria-valuemin")).toBe("25");

			handle.focus();
			await userEvent.keyboard("{Home}");
			expect(handle.getAttribute("aria-valuenow")).toBe("25");
		});
	});
});
