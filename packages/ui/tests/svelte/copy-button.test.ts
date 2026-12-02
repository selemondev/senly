import { CopyButton as ReactCopyButton } from "@senly/ui/react/copy-button";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { createRawSnippet, tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import CopyButton from "../../src/svelte/components/copy-button.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const label = createRawSnippet(() => ({ render: () => "<span>Copy</span>" }));
const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function mockClipboard(writeText: (text: string) => Promise<void>) {
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText },
	});
}

afterEach(() => {
	if (realClipboard)
		Object.defineProperty(navigator, "clipboard", realClipboard);
});

describe("CopyButton", () => {
	it("matches the React DOM contract for an icon-only button", async () => {
		const react = await renderReact(
			h(ReactCopyButton, { value: "cus_1", subject: "customer ID" }),
		);
		const { container } = render(CopyButton, {
			value: "cus_1",
			subject: "customer ID",
		});

		expect(snapshot(container)).toEqual(snapshot(react));
	});

	it("matches the React DOM contract for a labelled button with the icon at the end", async () => {
		const props = {
			value: "{}",
			subject: "payload",
			iconPlacement: "end",
			size: "sm",
			variant: "outline",
		} as const;
		const react = await renderReact(h(ReactCopyButton, props, "Copy"));
		const { container } = render(CopyButton, { ...props, children: label });

		expect(snapshot(container)).toEqual(snapshot(react));
		expect(container.querySelector("button")?.hasAttribute("aria-label")).toBe(
			false,
		);
	});

	it("copies the value, marks the button copied and announces it", async () => {
		const writeText = vi.fn(async () => {});
		mockClipboard(writeText);
		render(CopyButton, { value: () => "cus_1", subject: "customer ID" });
		const button = screen.getByRole("button", { name: "Copy customer ID" });

		await userEvent.click(button);
		await tick();
		expect(writeText).toHaveBeenCalledWith("cus_1");
		expect(button.dataset.copied).toBe("true");
		expect(screen.getByRole("status").textContent).toBe("Copied customer ID");
	});

	it("skips copying when onclick prevents default", async () => {
		const writeText = vi.fn(async () => {});
		mockClipboard(writeText);
		render(CopyButton, {
			value: "cus_1",
			subject: "customer ID",
			onclick: (event: MouseEvent) => event.preventDefault(),
		});

		await userEvent.click(screen.getByRole("button"));
		expect(writeText).not.toHaveBeenCalled();
	});
});
