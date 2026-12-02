import {
	Combobox as ReactCombobox,
	ComboboxContent as ReactComboboxContent,
	ComboboxEmpty as ReactComboboxEmpty,
	ComboboxGroup as ReactComboboxGroup,
	ComboboxGroupLabel as ReactComboboxGroupLabel,
	ComboboxInput as ReactComboboxInput,
	ComboboxItem as ReactComboboxItem,
	ComboboxList as ReactComboboxList,
	ComboboxSeparator as ReactComboboxSeparator,
} from "@senly/ui/react/combobox";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import ComboboxFixture from "./fixtures/combobox-fixture.svelte";
import ComboboxGroupFixture from "./fixtures/combobox-group-fixture.svelte";
import {
	reactAct,
	renderReact,
	snapshot,
	unmountReact,
} from "./forms-contract.js";

afterEach(unmountReact);

const except = {
	"combobox-content": ["tabindex", "data-align"],
	"senly-select__positioner": ["data-align"],
};

const frame = () =>
	new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const input = () =>
	screen.getByRole<HTMLInputElement>("combobox", { name: "Fruit" });
const options = () =>
	screen.queryAllByRole("option").map((option) => option.textContent?.trim());

describe("Combobox", () => {
	it("matches the React DOM contract closed and open", async () => {
		const react = await renderReact(
			h(
				ReactCombobox,
				{ items: ["Apple", "Banana", "Cherry"], defaultValue: "Apple" },
				h(ReactComboboxInput, { placeholder: "Search", "aria-label": "Fruit" }),
				h(
					ReactComboboxContent,
					null,
					h(ReactComboboxEmpty, null, "No fruit found."),
					h(ReactComboboxList, {
						children: (item: string) =>
							h(ReactComboboxItem, { key: item, value: item }, item),
					}),
				),
			),
		);
		const reactClosed = snapshot(document.body, except);
		await reactAct(() => {
			react.querySelector("input")?.focus();
			react
				.querySelector("input")
				?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
				);
		});
		await reactAct(frame);
		const reactOpen = snapshot(document.body, except);
		unmountReact();

		render(ComboboxFixture, { value: "Apple" });
		await tick();
		expect(snapshot(document.body, except)).toEqual(reactClosed);
		expect(input().value).toBe("Apple");

		input().focus();
		await userEvent.keyboard("{ArrowDown}");
		await screen.findByRole("listbox");
		await frame();
		expect(snapshot(document.body, except)).toEqual(reactOpen);
		expect(input().getAttribute("aria-controls")).toBe(
			screen.getByRole("listbox").id,
		);
	});

	it("matches the React DOM contract for a group, label and separator", async () => {
		await renderReact(
			h(
				ReactCombobox,
				{ open: true, multiple: true },
				h(ReactComboboxInput, { "aria-label": "Fruit" }),
				h(
					ReactComboboxContent,
					null,
					h(
						ReactComboboxList,
						null,
						h(
							ReactComboboxGroup,
							null,
							h(ReactComboboxGroupLabel, null, "Fruit"),
							h(ReactComboboxItem, { value: "Apple" }, "Apple"),
							h(ReactComboboxItem, { value: "Pear" }, "Pear"),
						),
						h(ReactComboboxSeparator),
					),
				),
			),
		);
		await reactAct(frame);
		const highlight = { ...except, "combobox-item": ["data-highlighted"] };
		const reactOpen = snapshot(document.body, highlight);
		unmountReact();

		render(ComboboxGroupFixture);
		await screen.findByRole("listbox");
		await frame();
		expect(snapshot(document.body, highlight)).toEqual(reactOpen);
	});

	it("opens on click and filters the items as the user types", async () => {
		render(ComboboxFixture);

		await userEvent.click(input());
		await screen.findByRole("listbox");
		expect(options()).toEqual(["Apple", "Banana", "Cherry"]);

		await userEvent.keyboard("an");
		expect(options()).toEqual(["Banana"]);
	});

	it("shows the empty message when nothing matches", async () => {
		render(ComboboxFixture);
		input().focus();

		await userEvent.keyboard("zz");
		await screen.findByRole("listbox");
		expect(options()).toEqual([]);
		expect(
			document.querySelector("[data-slot=combobox-empty]")?.textContent?.trim(),
		).toBe("No fruit found.");
	});

	it("selects the highlighted item with Enter and shows all items again on reopen", async () => {
		render(ComboboxFixture);
		input().focus();

		await userEvent.keyboard("ch");
		await screen.findByRole("listbox");
		await userEvent.keyboard("{Enter}");
		expect(screen.getByTestId("value").textContent).toBe("Cherry");
		expect(input().value).toBe("Cherry");
		expect(screen.queryByRole("listbox")).toBeNull();

		await userEvent.click(input());
		await screen.findByRole("listbox");
		expect(options()).toEqual(["Apple", "Banana", "Cherry"]);
	});

	it("keeps several values in multiple mode", async () => {
		render(ComboboxGroupFixture);

		await userEvent.click(await screen.findByRole("option", { name: "Apple" }));
		await userEvent.click(screen.getByRole("option", { name: "Pear" }));
		expect(screen.getByTestId("value").textContent).toBe("Apple,Pear");
	});
});
