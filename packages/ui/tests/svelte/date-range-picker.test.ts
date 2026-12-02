import { DateRangePicker as ReactDateRangePicker } from "@senly/ui/react/date-range-picker";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import DateRangePicker from "../../src/svelte/components/date-range-picker.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const minDate = new Date(2026, 8, 1);

describe("DateRangePicker", () => {
	it.each([
		["empty", {}],
		[
			"complete range",
			{ value: { from: new Date(2026, 8, 7), to: new Date(2026, 8, 10) } },
		],
	])("matches the React DOM contract (%s)", async (_name, props) => {
		const react = await renderReact(
			h(ReactDateRangePicker, { ...props, minDate, locale: "en-US" }),
		);
		const { container } = render(DateRangePicker, {
			...props,
			minDate,
			locale: "en-US",
		});
		await tick();

		expect(snapshot(container)).toEqual(snapshot(react));
		expect(
			container.querySelector(".senly-date-range-picker__status")?.textContent,
		).toBe(
			react.querySelector(".senly-date-range-picker__status")?.textContent,
		);
		expect(container.querySelector(".rdp-weeks")?.textContent).toBe(
			react.querySelector(".rdp-weeks")?.textContent,
		);
	});

	it("picks a start, then an end, and reports the length", async () => {
		const onChange = vi.fn();
		const { container } = render(DateRangePicker, {
			minDate,
			locale: "en-US",
			onChange,
		});
		expect(
			screen
				.getByRole("button", { name: /Start/ })
				.getAttribute("aria-pressed"),
		).toBe("true");

		await userEvent.click(
			screen.getByRole("button", { name: "Monday, September 7th, 2026" }),
		);
		expect(onChange).toHaveBeenLastCalledWith({
			from: new Date(2026, 8, 7),
			to: undefined,
		});
		expect(screen.getByText("Pick end date")).toBeTruthy();
		expect(
			screen.getByRole("button", { name: /End/ }).getAttribute("aria-pressed"),
		).toBe("true");

		await userEvent.click(
			screen.getByRole("button", { name: "Thursday, September 10th, 2026" }),
		);
		expect(onChange).toHaveBeenLastCalledWith({
			from: new Date(2026, 8, 7),
			to: new Date(2026, 8, 10),
		});
		const status = container.querySelector(".senly-date-range-picker__status");
		expect(status?.textContent).toBe("3 days");
		expect(status?.hasAttribute("data-complete")).toBe(true);
	});

	it("applies a preset and clears it", async () => {
		render(DateRangePicker, {
			minDate,
			value: { from: new Date(2026, 8, 7), to: undefined },
		});
		const week = screen.getByRole("button", { name: "1 week" });

		await userEvent.click(week);
		expect(week.getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByText("7 days")).toBeTruthy();

		await userEvent.click(screen.getByRole("button", { name: "Clear" }));
		expect(screen.getByText("Add dates")).toBeTruthy();
		expect(
			screen.getByRole("button", { name: "Clear" }).hasAttribute("disabled"),
		).toBe(true);
	});
});
