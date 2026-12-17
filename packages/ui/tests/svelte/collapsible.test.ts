import * as React from "@senly/ui/react/collapsible";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import CollapsibleFixture from "./fixtures/collapsible-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const except = { "*": ["data-state"] };

describe("Collapsible", () => {
	it.each([true, false])(
		"matches the React DOM contract when open=%s",
		async (open) => {
			const react = await renderReact(
				h(
					React.Collapsible,
					{ defaultOpen: open },
					h(React.CollapsibleTrigger, null, "Details"),
					h(React.CollapsibleContent, null, "Body"),
				),
			);
			const { container } = render(CollapsibleFixture, { open });
			await tick();

			expect(snapshot(container, except)).toEqual(snapshot(react, except));
		},
	);

	it("toggles the panel and the bound open state", async () => {
		render(CollapsibleFixture);
		const trigger = screen.getByRole("button", { name: "Details" });
		expect(screen.queryByText("Body")).toBeNull();

		await userEvent.click(trigger);
		expect(screen.getByTestId("open").textContent).toBe("true");
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const panel = screen.getByText("Body").parentElement;
		expect(trigger.getAttribute("aria-controls")).toBe(panel?.id);
		expect(panel?.hasAttribute("data-open")).toBe(true);

		await userEvent.click(trigger);
		expect(screen.getByTestId("open").textContent).toBe("false");
		expect(trigger.hasAttribute("aria-controls")).toBe(false);
	});

	it("keeps a closed panel mounted and hidden with keepMounted", () => {
		render(CollapsibleFixture, { keepMounted: true });
		const panel = screen.getByText("Body").parentElement;

		expect(panel?.hidden).toBe(true);
		expect(panel?.hasAttribute("data-closed")).toBe(true);
	});

	it("does not toggle when disabled", async () => {
		render(CollapsibleFixture, { disabled: true });

		await userEvent.click(screen.getByRole("button", { name: "Details" }));
		expect(screen.getByTestId("open").textContent).toBe("false");
	});
});
