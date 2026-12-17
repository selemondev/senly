import * as React from "@senly/ui/react/accordion";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import AccordionFixture from "./fixtures/accordion-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const except = { "*": ["data-state"] };

function reactAccordion(value: string[]) {
	return h(
		React.Accordion,
		{ defaultValue: value },
		h(
			React.AccordionItem,
			{ value: "one" },
			h(React.AccordionTrigger, null, "Q1"),
			h(React.AccordionContent, null, "A1"),
		),
		h(
			React.AccordionItem,
			{ value: "two" },
			h(React.AccordionTrigger, null, "Q2"),
			h(React.AccordionContent, null, "A2"),
		),
		h(
			React.AccordionItem,
			{ value: "three", disabled: true },
			h(React.AccordionTrigger, null, "Q3"),
			h(React.AccordionContent, null, "A3"),
		),
	);
}

describe("Accordion", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(reactAccordion(["one"]));
		const { container } = render(AccordionFixture, { value: ["one"] });
		await tick();

		expect(snapshot(container, except)).toEqual(snapshot(react, except));
	});

	it("opens one item at a time and links the trigger to its region", async () => {
		const onValueChange = vi.fn();
		render(AccordionFixture, { onValueChange });
		const first = screen.getByRole("button", { name: "Q1" });
		const second = screen.getByRole("button", { name: "Q2" });

		await userEvent.click(first);
		expect(first.getAttribute("aria-expanded")).toBe("true");
		expect(first.hasAttribute("data-panel-open")).toBe(true);
		const region = screen.getByRole("region", { name: "Q1" });
		expect(first.getAttribute("aria-controls")).toBe(region.id);
		expect(onValueChange).toHaveBeenLastCalledWith(["one"]);

		await userEvent.click(second);
		expect(screen.getByTestId("open").textContent).toBe("two");
		expect(first.getAttribute("aria-expanded")).toBe("false");
		expect(
			first.closest("[data-slot=accordion-item]")?.hasAttribute("data-closed"),
		).toBe(true);

		await userEvent.click(second);
		expect(screen.getByTestId("open").textContent).toBe("");
	});

	it("keeps several items open in multiple mode", async () => {
		render(AccordionFixture, { multiple: true });

		await userEvent.click(screen.getByRole("button", { name: "Q1" }));
		await userEvent.click(screen.getByRole("button", { name: "Q2" }));
		expect(screen.getByTestId("open").textContent).toBe("one,two");
	});

	it("moves focus with the arrow keys and toggles with Enter", async () => {
		render(AccordionFixture);
		const first = screen.getByRole("button", { name: "Q1" });
		first.focus();

		await userEvent.keyboard("{ArrowDown}");
		const second = screen.getByRole("button", { name: "Q2" });
		expect(document.activeElement).toBe(second);
		await userEvent.keyboard("{Enter}");
		expect(screen.getByTestId("open").textContent).toBe("two");
	});

	it("does not open a disabled item", async () => {
		render(AccordionFixture);
		const disabled = screen.getByRole("button", { name: "Q3" });

		expect(disabled.hasAttribute("disabled")).toBe(true);
		await userEvent.click(disabled);
		expect(screen.getByTestId("open").textContent).toBe("");
	});
});
