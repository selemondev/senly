import * as React from "@senly/ui/react/toolbar";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import ToolbarFixture from "./fixtures/toolbar-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Toolbar", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				React.Toolbar,
				{ "aria-label": "Format" },
				h(
					React.ToolbarGroup,
					null,
					h(React.ToolbarButton, null, "Bold"),
					h(React.ToolbarButton, { disabled: true }, "Italic"),
				),
				h(React.ToolbarSeparator),
				h(React.ToolbarLink, { href: "/docs" }, "Docs"),
			),
		);
		const { container } = render(ToolbarFixture);
		await tick();

		expect(snapshot(container)).toEqual(snapshot(react));
	});

	it("roves focus across items, including a disabled button", async () => {
		render(ToolbarFixture);
		await tick();
		const bold = screen.getByRole("button", { name: "Bold" });
		const italic = screen.getByRole("button", { name: "Italic" });
		const docs = screen.getByRole("link", { name: "Docs" });
		bold.focus();

		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement).toBe(italic);
		expect(italic.getAttribute("tabindex")).toBe("0");
		expect(bold.getAttribute("tabindex")).toBe("-1");
		await userEvent.keyboard("{End}");
		expect(document.activeElement).toBe(docs);
		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement).toBe(bold);
		await userEvent.keyboard("{ArrowLeft}");
		expect(document.activeElement).toBe(docs);
		await userEvent.keyboard("{Home}");
		expect(document.activeElement).toBe(bold);
	});

	it("stops at the ends without loopFocus", async () => {
		render(ToolbarFixture, { loopFocus: false });
		await tick();
		const bold = screen.getByRole("button", { name: "Bold" });
		bold.focus();

		await userEvent.keyboard("{ArrowLeft}");
		expect(document.activeElement).toBe(bold);
	});

	it("blocks presses on a disabled button", async () => {
		const onBold = vi.fn();
		const onItalic = vi.fn();
		render(ToolbarFixture, { onBold, onItalic });

		await userEvent.click(screen.getByRole("button", { name: "Bold" }));
		await userEvent.click(screen.getByRole("button", { name: "Italic" }));
		expect(onBold).toHaveBeenCalledOnce();
		expect(onItalic).not.toHaveBeenCalled();
	});
});
