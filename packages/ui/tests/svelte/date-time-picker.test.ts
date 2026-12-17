import { DateTimePicker as ReactDateTimePicker } from "@senly/ui/react/date-time-picker";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import DateTimePicker from "../../src/svelte/components/date-time-picker.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const except = { "*": ["data-state"] };
const noop = () => {};

describe("DateTimePicker", () => {
	it.each([
		["empty", { value: "" }],
		[
			"datetime value, clearable",
			{ value: "2026-09-07T14:30", clearable: true, locale: "en-US" },
		],
		[
			"date mode, invalid",
			{
				mode: "date" as const,
				value: "2026-09-07",
				invalid: true,
				locale: "en-US",
			},
		],
	])("matches the React trigger contract (%s)", async (_name, props) => {
		const react = await renderReact(
			h(ReactDateTimePicker, {
				...props,
				onValueChange: noop,
				"aria-label": "Starts",
			}),
		);
		const { container } = render(DateTimePicker, {
			...props,
			"aria-label": "Starts",
		});
		await tick();

		expect(snapshot(container, except)).toEqual(snapshot(react, except));
		const trigger = container.querySelector(".senly-date-time-picker__trigger");
		const reactTrigger = react.querySelector(
			".senly-date-time-picker__trigger",
		);
		expect(trigger?.textContent).toBe(reactTrigger?.textContent);
		expect(trigger?.getAttribute("aria-invalid")).toBe(
			reactTrigger?.getAttribute("aria-invalid") ?? null,
		);
	});

	it("takes a typed date and keeps the time", async () => {
		const onValueChange = vi.fn();
		render(DateTimePicker, {
			value: "2026-09-07T14:30",
			onValueChange,
			"aria-label": "Starts",
		});

		await userEvent.click(screen.getByRole("button", { name: "Starts" }));
		const typed = await screen.findByLabelText("Date");
		await userEvent.clear(typed);
		await userEvent.type(typed, "2026-09-10");

		expect(onValueChange).toHaveBeenLastCalledWith("2026-09-10T14:30");
	});

	it("steps the hour with the arrow keys and clamps to max", async () => {
		const onValueChange = vi.fn();
		render(DateTimePicker, {
			value: "2026-09-07T14:30",
			max: "2026-09-07T15:00",
			onValueChange,
			"aria-label": "Starts",
		});

		await userEvent.click(screen.getByRole("button", { name: "Starts" }));
		const hours = await screen.findByLabelText("Hours");
		expect(hours).toHaveProperty("value", "14");
		hours.focus();
		await userEvent.keyboard("{ArrowUp}");
		expect(onValueChange).toHaveBeenLastCalledWith("2026-09-07T15:00");
		await userEvent.keyboard("{ArrowUp}");
		expect(onValueChange).toHaveBeenLastCalledWith("2026-09-07T15:00");
	});

	it("selects a day and closes in date mode", async () => {
		const onValueChange = vi.fn();
		render(DateTimePicker, {
			mode: "date",
			value: "2026-09-07",
			onValueChange,
			"aria-label": "Due",
		});

		await userEvent.click(screen.getByRole("button", { name: "Due" }));
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Thursday, September 10th, 2026",
			}),
		);

		expect(onValueChange).toHaveBeenLastCalledWith("2026-09-10");
		expect(screen.getByRole("button", { name: "Due" }).textContent).toBe(
			new Date(2026, 8, 10).toLocaleString(undefined, {
				month: "short",
				day: "numeric",
				year: "numeric",
			}),
		);
	});

	it("keeps the chosen day selected when it is clicked again", async () => {
		const onValueChange = vi.fn();
		render(DateTimePicker, {
			value: "2026-09-07T14:30",
			onValueChange,
			"aria-label": "Starts",
		});

		await userEvent.click(screen.getByRole("button", { name: "Starts" }));
		const day = await screen.findByRole("button", {
			name: "Monday, September 7th, 2026, selected",
		});
		await userEvent.click(day);

		expect(onValueChange).not.toHaveBeenCalled();
		expect(day.closest("td")?.getAttribute("aria-selected")).toBe("true");
	});

	it("clears the value from the inline clear button", async () => {
		const onValueChange = vi.fn();
		render(DateTimePicker, {
			value: "2026-09-07T14:30",
			clearable: true,
			onValueChange,
			"aria-label": "Starts",
		});

		await userEvent.click(
			screen.getByRole("button", { name: "Clear date and time" }),
		);

		expect(onValueChange).toHaveBeenLastCalledWith("");
		expect(document.activeElement).toBe(
			screen.getByRole("button", { name: "Starts" }),
		);
		expect(
			screen.queryByRole("button", { name: "Clear date and time" }),
		).toBeNull();
	});
});
