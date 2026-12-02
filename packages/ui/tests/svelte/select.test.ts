import { Field as ReactField } from "@senly/ui/react/field";
import {
	Select as ReactSelect,
	SelectContent as ReactSelectContent,
	SelectGroup as ReactSelectGroup,
	SelectItem as ReactSelectItem,
	SelectLabel as ReactSelectLabel,
	SelectSeparator as ReactSelectSeparator,
	SelectTrigger as ReactSelectTrigger,
	SelectValue as ReactSelectValue,
} from "@senly/ui/react/select";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import SelectGroupFixture from "./fixtures/select-group-fixture.svelte";
import {
	reactAct,
	renderReact,
	snapshot,
	unmountReact,
} from "./forms-contract.js";

afterEach(unmountReact);

const except = {
	"select-trigger": ["tabindex"],
	"select-item": ["tabindex"],
};

const frame = () =>
	new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

describe("Select", () => {
	it("matches the React DOM contract closed and open, with a group, label and separator", async () => {
		const react = await renderReact(
			h(
				ReactField,
				{ required: true },
				h(
					ReactSelect,
					{
						defaultValue: "beta",
						items: [
							{ value: "alpha", label: "Alpha" },
							{ value: "beta", label: "Beta" },
						],
					},
					h(ReactSelectTrigger, { "aria-label": "Plan" }, h(ReactSelectValue)),
					h(
						ReactSelectContent,
						null,
						h(
							ReactSelectGroup,
							null,
							h(ReactSelectLabel, null, "Plans"),
							h(ReactSelectItem, { value: "alpha" }, "Alpha"),
							h(ReactSelectItem, { value: "beta" }, "Beta"),
						),
						h(ReactSelectSeparator),
					),
				),
			),
		);
		const reactClosed = snapshot(document.body, except);
		await reactAct(() =>
			react.querySelector<HTMLElement>("[data-slot=select-trigger]")?.click(),
		);
		const reactOpen = snapshot(document.body, except);
		const reactLabelled = document
			.querySelector("[data-slot=select-group]")
			?.getAttribute("aria-labelledby");
		expect(reactLabelled).toBe(
			document.querySelector("[data-slot=select-label]")?.id,
		);
		unmountReact();

		render(SelectGroupFixture);
		expect(snapshot(document.body, except)).toEqual(reactClosed);

		await userEvent.click(screen.getByRole("combobox", { name: "Plan" }));
		await screen.findByRole("listbox");
		await frame();
		expect(snapshot(document.body, except)).toEqual(reactOpen);
		expect(
			document
				.querySelector("[data-slot=select-group]")
				?.getAttribute("aria-labelledby"),
		).toBe(document.querySelector("[data-slot=select-label]")?.id);
	});

	it("selects an item inside a group", async () => {
		render(SelectGroupFixture);

		await userEvent.click(screen.getByRole("combobox", { name: "Plan" }));
		await userEvent.click(await screen.findByRole("option", { name: "Alpha" }));
		expect(screen.getByTestId("selected").textContent).toBe("alpha");
		expect(
			screen
				.getByRole("combobox", { name: "Plan" })
				.getAttribute("aria-required"),
		).toBe("true");
	});
});
