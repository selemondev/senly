import { Calendar as ReactCalendar } from "@senly/ui/react/calendar";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import Calendar from "../../src/svelte/components/calendar.svelte";
import { cleanupReact, renderReact } from "./layout-contract.js";

afterEach(cleanupReact);

const today = new Date(2026, 8, 15);
const september = new Date(2026, 8, 1);

function structure(scope: Element): string[] {
	const root = scope.querySelector('[data-slot="calendar"]');
	if (!root) throw new Error("missing calendar");
	return [root, ...root.querySelectorAll("*")].map((node) => {
		const attributes = Array.from(
			node.attributes,
			({ name, value }) => `${name}=${value}`,
		).sort();
		const text = node.children.length === 0 ? node.textContent : "";
		return `${node.tagName.toLowerCase()} ${attributes.join(" ")} ${text}`;
	});
}

describe("Calendar", () => {
	it("matches react-day-picker's DOM for a single date", async () => {
		const props = {
			mode: "single" as const,
			defaultMonth: september,
			selected: new Date(2026, 8, 7),
			disabled: { before: new Date(2026, 8, 3) },
			startMonth: september,
			today,
		};
		const react = await renderReact(
			h(ReactCalendar, { ...props, className: "consumer-class" }),
		);
		const { container } = render(Calendar, {
			...props,
			class: "consumer-class",
		});
		await tick();

		expect(structure(container)).toEqual(structure(react));
	});

	it("matches react-day-picker's DOM for a range starting on Monday", async () => {
		const props = {
			mode: "range" as const,
			defaultMonth: september,
			selected: { from: new Date(2026, 8, 7), to: new Date(2026, 8, 10) },
			showOutsideDays: false,
			weekStartsOn: 1 as const,
			today,
		};
		const react = await renderReact(h(ReactCalendar, props));
		const { container } = render(Calendar, props);
		await tick();

		expect(structure(container)).toEqual(structure(react));
	});

	it("selects a day and clears it on a second click", async () => {
		render(Calendar, { mode: "single", defaultMonth: september, today });
		const day = screen.getByRole("button", {
			name: "Thursday, September 10th, 2026",
		});

		await userEvent.click(day);
		expect(day.closest("td")?.getAttribute("aria-selected")).toBe("true");
		expect(day.getAttribute("aria-label")).toBe(
			"Thursday, September 10th, 2026, selected",
		);

		await userEvent.click(day);
		expect(day.closest("td")?.hasAttribute("aria-selected")).toBe(false);
	});

	it("leaves a controlled selection to the onSelect owner", async () => {
		const onSelect = vi.fn();
		const selected = new Date(2026, 8, 10);
		render(Calendar, {
			mode: "single",
			defaultMonth: september,
			today,
			selected,
			onSelect,
		});
		const day = screen.getByRole("button", {
			name: "Thursday, September 10th, 2026, selected",
		});

		await userEvent.click(day);
		expect(onSelect).toHaveBeenLastCalledWith(undefined, selected);
		expect(day.closest("td")?.getAttribute("aria-selected")).toBe("true");

		await userEvent.click(
			screen.getByRole("button", { name: "Friday, September 11th, 2026" }),
		);
		expect(onSelect).toHaveBeenLastCalledWith(
			new Date(2026, 8, 11),
			new Date(2026, 8, 11),
		);
		expect(day.closest("td")?.getAttribute("aria-selected")).toBe("true");
	});

	it("builds a range across two clicks", async () => {
		const { container } = render(Calendar, {
			mode: "range",
			defaultMonth: september,
			today,
		});

		await userEvent.click(
			screen.getByRole("button", { name: "Monday, September 7th, 2026" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Thursday, September 10th, 2026" }),
		);

		expect(container.querySelector('[data-day="2026-09-07"]')?.className).toBe(
			"rdp-day rdp-selected rdp-range_start",
		);
		expect(container.querySelector('[data-day="2026-09-08"]')?.className).toBe(
			"rdp-day rdp-selected rdp-range_middle",
		);
		expect(container.querySelector('[data-day="2026-09-10"]')?.className).toBe(
			"rdp-day rdp-focused rdp-selected rdp-range_end",
		);
	});

	it("moves focus with the keyboard and follows it into the next month", async () => {
		const onMonthChange = vi.fn();
		render(Calendar, {
			mode: "single",
			defaultMonth: september,
			today,
			onMonthChange,
		});
		const todayButton = screen.getByRole("button", {
			name: "Today, Tuesday, September 15th, 2026",
		});
		expect(todayButton.getAttribute("tabindex")).toBe("0");

		todayButton.focus();
		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Wednesday, September 16th, 2026",
		);

		await userEvent.keyboard("{ArrowDown}");
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Wednesday, September 23rd, 2026",
		);

		await userEvent.keyboard("{PageDown}");
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Friday, October 23rd, 2026",
		);
		expect(onMonthChange).toHaveBeenLastCalledWith(new Date(2026, 9, 1));
		expect(screen.getByRole("grid").getAttribute("aria-label")).toBe(
			"October 2026",
		);
	});

	it("stops the previous button at startMonth and pages forward", async () => {
		render(Calendar, {
			mode: "single",
			defaultMonth: september,
			startMonth: september,
			today,
		});
		const previous = screen.getByRole("button", {
			name: "Go to the Previous Month",
		});

		expect(previous.getAttribute("aria-disabled")).toBe("true");
		await userEvent.click(previous);
		expect(screen.getByRole("grid").getAttribute("aria-label")).toBe(
			"September 2026",
		);

		await userEvent.click(
			screen.getByRole("button", { name: "Go to the Next Month" }),
		);
		expect(screen.getByRole("grid").getAttribute("aria-label")).toBe(
			"October 2026",
		);
		expect(
			screen
				.getByRole("button", { name: "Go to the Previous Month" })
				.hasAttribute("aria-disabled"),
		).toBe(false);
	});

	it("does not select a disabled day", async () => {
		const onSelect = vi.fn();
		render(Calendar, {
			mode: "single",
			defaultMonth: september,
			today,
			disabled: { dayOfWeek: [0, 6] },
			onSelect,
		});
		const sunday = screen.getByRole("button", {
			name: "Sunday, September 6th, 2026",
		});

		expect(sunday.hasAttribute("disabled")).toBe(true);
		await userEvent.click(sunday);
		expect(onSelect).not.toHaveBeenCalled();
	});
});
