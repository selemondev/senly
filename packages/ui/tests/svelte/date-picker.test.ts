import { DatePicker as ReactDatePicker } from "@senly/ui/react/date-picker";
import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import DatePicker from "../../src/svelte/components/date-picker.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const except = { "*": ["data-state"] };

describe("DatePicker", () => {
	it.each([
		["placeholder", { placeholder: "When?" }],
		["value", { value: new Date(2026, 8, 7), locale: "en-US" }],
		["disabled", { disabled: true }],
	])("matches the React trigger contract (%s)", async (_name, props) => {
		const react = await renderReact(
			h(ReactDatePicker, { ...props, className: "consumer-class" }),
		);
		const { container } = render(DatePicker, {
			...props,
			class: "consumer-class",
		});
		await tick();

		expect(snapshot(container, except)).toEqual(snapshot(react, except));
		expect(
			container.querySelector('[data-slot="date-picker"]')?.textContent,
		).toBe(react.querySelector('[data-slot="date-picker"]')?.textContent);
	});

	it("opens a calendar, picks a day and closes", async () => {
		const onChange = vi.fn();
		render(DatePicker, {
			value: new Date(2026, 8, 7),
			locale: "en-US",
			onChange,
		});
		const trigger = screen.getByRole("button", { name: /Sep 7, 2026/ });

		await userEvent.click(trigger);
		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Thursday, September 10th, 2026",
			}),
		);

		expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 8, 10));
		expect(trigger.textContent).toBe("Sep 10, 2026");
		expect(trigger.hasAttribute("data-placeholder")).toBe(false);
		await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
	});

	it("blocks days before minDate", async () => {
		render(DatePicker, {
			defaultValue: new Date(2026, 8, 10),
			minDate: new Date(2026, 8, 5),
		});

		await userEvent.click(screen.getByRole("button", { name: /2026/ }));
		const blocked = await screen.findByRole("button", {
			name: "Friday, September 4th, 2026",
		});
		expect(blocked.hasAttribute("disabled")).toBe(true);
		expect(
			screen
				.getByRole("button", { name: "Go to the Previous Month" })
				.getAttribute("aria-disabled"),
		).toBe("true");
	});
});
