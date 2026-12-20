// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	DateTimePicker,
	type DateTimePickerProps,
} from "../../src/date-time-picker";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type HarnessProps = Partial<DateTimePickerProps> & {
	initial?: string;
	changes: string[];
};

function Harness({ initial = "", changes, ...props }: HarnessProps) {
	const [value, setValue] = useState(initial);
	return (
		<DateTimePicker
			aria-label="Trial ends"
			locale="en-US"
			{...props}
			value={value}
			onValueChange={(next) => {
				changes.push(next);
				setValue(next);
			}}
		/>
	);
}

let root: Root | null = null;

function renderPicker(props: Omit<HarnessProps, "changes"> = {}) {
	const changes: string[] = [];
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => root?.render(<Harness changes={changes} {...props} />));
	return { host, changes };
}

function trigger() {
	const element = document.querySelector<HTMLButtonElement>(
		'[data-slot="popover-trigger"]',
	);
	if (!element) throw new Error("No picker trigger");
	return element;
}

function shown() {
	return trigger().querySelector(".senly-date-picker__value")?.textContent;
}

async function open() {
	await act(async () => trigger().click());
}

function popup() {
	const element = document.querySelector<HTMLElement>(
		'[data-slot="popover-content"]',
	);
	if (!element) throw new Error("Picker is closed");
	return element;
}

function isOpen() {
	return trigger().getAttribute("aria-expanded") === "true";
}

function dayButton(day: number) {
	const found = Array.from(
		popup().querySelectorAll<HTMLButtonElement>(".rdp-day_button"),
	).find((element) => element.textContent === String(day));
	if (!found) throw new Error(`No day ${day} in the visible month`);
	return found;
}

function click(element: HTMLElement) {
	act(() => element.click());
}

function segment(label: "Hours" | "Minutes") {
	const input = popup().querySelector<HTMLInputElement>(
		`input[aria-label="${label}"]`,
	);
	if (!input) throw new Error(`No ${label} segment`);
	return input;
}

function type(input: HTMLInputElement, text: string) {
	const setValue = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	act(() => {
		setValue?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function press(element: HTMLElement, key: string) {
	act(() => {
		element.dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});
}

function footerButton(label: string) {
	const found = Array.from(
		popup().querySelectorAll<HTMLButtonElement>(
			".senly-date-time-picker__footer button",
		),
	).find((element) => element.textContent === label);
	if (!found) throw new Error(`No ${label} button`);
	return found;
}

function clearIcon() {
	return document.querySelector<HTMLButtonElement>(
		".senly-date-time-picker__clear",
	);
}

function clearIconOrThrow() {
	const element = clearIcon();
	if (!element) throw new Error("No clear button");
	return element;
}

function rovingDay() {
	const element = popup().querySelector<HTMLElement>(
		'.rdp-day_button[tabindex="0"]',
	);
	if (!element) throw new Error("No focusable day");
	return element;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(2026, 10, 13, 9, 7));
});

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
	vi.useRealTimers();
});

describe("DateTimePicker in date-and-time mode", () => {
	it("shows a stored value as a date and a 24-hour time", () => {
		renderPicker({ initial: "2026-11-13T10:00" });

		expect(shown()).toBe("Nov 13, 2026, 10:00");
		expect(trigger().hasAttribute("data-placeholder")).toBe(false);
	});

	it("opens on the stored month with the stored time in the segments", async () => {
		renderPicker({ initial: "2026-11-13T10:45" });
		await open();

		expect(segment("Hours").value).toBe("10");
		expect(segment("Minutes").value).toBe("45");
		expect(dayButton(13).closest("td")?.getAttribute("data-selected")).toBe(
			"true",
		);
	});

	it("keeps the stored time when another day is picked", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:45" });
		await open();
		click(dayButton(20));

		expect(changes).toEqual(["2026-11-20T10:45"]);
		expect(shown()).toBe("Nov 20, 2026, 10:45");
		expect(isOpen()).toBe(true);
	});

	it("writes a changed hour and minute without moving the day", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:45" });
		await open();
		type(segment("Hours"), "7");
		type(segment("Minutes"), "05");

		expect(changes).toEqual(["2026-11-13T07:45", "2026-11-13T07:05"]);
	});

	it("starts a picked day at 00:00 when no time was stored", async () => {
		const { changes } = renderPicker();
		await open();
		click(dayButton(20));

		expect(changes).toEqual(["2026-11-20T00:00"]);
	});

	it("fills in the current date and time with Now", async () => {
		const { changes } = renderPicker();
		await open();
		click(footerButton("Now"));

		expect(changes).toEqual(["2026-11-13T09:07"]);
		expect(isOpen()).toBe(true);
	});

	it("jumps to a typed date and keeps the stored time", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:45" });
		await open();
		const typed = popup().querySelector<HTMLInputElement>(
			".senly-date-time-picker__typed-input",
		);
		if (!typed) throw new Error("No typed date input");
		type(typed, "2031-4-15");

		expect(changes).toEqual(["2031-04-15T10:45"]);
		expect(popup().querySelector('[aria-label="Month"]')?.textContent).toBe(
			"April",
		);
		expect(popup().querySelector('[aria-label="Year"]')?.textContent).toBe(
			"2031",
		);
	});

	it("closes with Done and leaves the value unchanged", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		click(footerButton("Done"));

		expect(isOpen()).toBe(false);
		expect(changes).toEqual([]);
	});
});

describe("DateTimePicker in date-only mode", () => {
	it("shows a date without a time and hides the time segments", async () => {
		renderPicker({ mode: "date", initial: "2026-11-13" });

		expect(shown()).toBe("Nov 13, 2026");
		await open();
		expect(popup().querySelector('input[aria-label="Hours"]')).toBeNull();
		expect(popup().textContent).not.toContain("Time");
	});

	it("drops the time from a stored date-and-time value on display and on write", async () => {
		const { changes } = renderPicker({
			mode: "date",
			initial: "2026-11-13T10:00",
		});

		expect(shown()).toBe("Nov 13, 2026");
		await open();
		click(dayButton(20));
		expect(changes).toEqual(["2026-11-20"]);
	});

	it("closes after a day is picked", async () => {
		renderPicker({ mode: "date", initial: "2026-11-13" });
		await open();
		click(dayButton(20));

		expect(isOpen()).toBe(false);
	});

	it("labels the shortcut Today and writes today's date", async () => {
		const { changes } = renderPicker({ mode: "date" });
		await open();
		click(footerButton("Today"));

		expect(changes).toEqual(["2026-11-13"]);
		expect(isOpen()).toBe(false);
	});

	it("shows the date-only placeholder", () => {
		renderPicker({ mode: "date" });

		expect(shown()).toBe("Pick a date");
	});
});

describe("DateTimePicker with an empty value", () => {
	it("shows the placeholder, marks the trigger and offers no clear button", () => {
		renderPicker({ clearable: true });

		expect(shown()).toBe("Pick a date and time");
		expect(trigger().hasAttribute("data-placeholder")).toBe(true);
		expect(clearIcon()).toBeNull();
	});

	it("shows a custom placeholder", () => {
		renderPicker({ placeholder: "Never ends" });

		expect(shown()).toBe("Never ends");
	});

	it("opens on the current month with empty time segments", async () => {
		renderPicker();
		await open();

		expect(segment("Hours").value).toBe("");
		expect(segment("Minutes").value).toBe("");
		expect(popup().querySelector('[aria-label="Month"]')?.textContent).toBe(
			"November",
		);
		expect(popup().querySelector('[data-selected="true"]')).toBeNull();
	});

	it("selects today when only a minute is typed", async () => {
		const { changes } = renderPicker();
		await open();
		type(segment("Minutes"), "30");

		expect(changes).toEqual(["2026-11-13T00:30"]);
	});

	it("opens on the minimum's month when the minimum is in the future", async () => {
		renderPicker({ min: "2027-03-02T08:00" });
		await open();

		expect(popup().querySelector('[aria-label="Month"]')?.textContent).toBe(
			"March",
		);
	});
});

describe("DateTimePicker with the impossible value 2026-13-45T10:00", () => {
	it("treats it as empty instead of rolling it over to 2027-02-14", () => {
		renderPicker({ initial: "2026-13-45T10:00" });

		expect(shown()).toBe("Pick a date and time");
		expect(trigger().hasAttribute("data-placeholder")).toBe(true);
	});

	it("opens on the current month with nothing selected and empty time segments", async () => {
		renderPicker({ initial: "2026-13-45T10:00" });
		await open();

		expect(popup().querySelector('[aria-label="Month"]')?.textContent).toBe(
			"November",
		);
		expect(popup().querySelector('[data-selected="true"]')).toBeNull();
		expect(segment("Hours").value).toBe("");
	});

	it("never writes the impossible value back when only the time is changed", async () => {
		const { changes } = renderPicker({ initial: "2026-13-45T10:00" });
		await open();
		type(segment("Hours"), "11");

		expect(changes).toEqual(["2026-11-13T11:00"]);
	});

	it("is replaced by the picked day", async () => {
		const { changes } = renderPicker({ initial: "2026-13-45T10:00" });
		await open();
		click(dayButton(20));

		expect(changes).toEqual(["2026-11-20T00:00"]);
	});

	it("still shows the clear button so the stored value can be removed", () => {
		const { changes } = renderPicker({
			initial: "2026-13-45T10:00",
			clearable: true,
		});
		click(clearIconOrThrow());

		expect(changes).toEqual([""]);
	});

	it.each([
		"2026-13-01T10:00",
		"2026-00-10T10:00",
		"2026-11-31T10:00",
		"2026-11-00T10:00",
		"2027-02-29T10:00",
		"2026-11-13T24:00",
		"2026-11-13T10:60",
	])("treats %s as empty", (impossible) => {
		renderPicker({ initial: impossible });

		expect(shown()).toBe("Pick a date and time");
	});

	it.each([
		["2028-02-29T10:00", "Feb 29, 2028, 10:00"],
		["2026-12-31T23:59", "Dec 31, 2026, 23:59"],
		["2026-01-01T00:00", "Jan 1, 2026, 00:00"],
	])("keeps the real date %s", (real, display) => {
		renderPicker({ initial: real });

		expect(shown()).toBe(display);
	});

	it("treats an unparseable string as empty", () => {
		renderPicker({ initial: "next friday" });

		expect(shown()).toBe("Pick a date and time");
	});
});

describe("DateTimePicker minimum and maximum clamp what the picker writes", () => {
	it("disables days outside the range so they cannot be picked", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-15T10:00",
			min: "2026-11-10T08:00",
			max: "2026-11-20T18:00",
		});
		await open();

		expect(dayButton(9).disabled).toBe(true);
		expect(dayButton(21).disabled).toBe(true);
		expect(dayButton(10).disabled).toBe(false);
		expect(dayButton(20).disabled).toBe(false);
		click(dayButton(9));
		click(dayButton(21));
		expect(changes).toEqual([]);
	});

	it("clamps a time before the minimum on the minimum day up to the minimum", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-10T09:00",
			min: "2026-11-10T08:30",
		});
		await open();
		press(segment("Hours"), "ArrowDown");
		press(segment("Hours"), "ArrowDown");

		expect(changes).toEqual(["2026-11-10T08:30", "2026-11-10T08:30"]);
	});

	it("clamps a time after the maximum on the maximum day down to the maximum", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-20T17:00",
			max: "2026-11-20T18:15",
		});
		await open();
		press(segment("Hours"), "ArrowUp");
		press(segment("Hours"), "ArrowUp");

		expect(changes).toEqual(["2026-11-20T18:00", "2026-11-20T18:15"]);
	});

	it("keeps a value that sits exactly on the minimum and on the maximum", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-15T12:00",
			min: "2026-11-15T10:00",
			max: "2026-11-15T14:00",
		});
		await open();
		type(segment("Hours"), "10");
		type(segment("Hours"), "14");

		expect(changes).toEqual(["2026-11-15T10:00", "2026-11-15T14:00"]);
	});

	it("clamps Now up to a minimum in the future", async () => {
		const { changes } = renderPicker({ min: "2026-12-01T08:00" });
		await open();
		click(footerButton("Now"));

		expect(changes).toEqual(["2026-12-01T08:00"]);
	});

	it("clamps Now down to a maximum in the past", async () => {
		const { changes } = renderPicker({ max: "2026-10-01T08:00" });
		await open();
		click(footerButton("Now"));

		expect(changes).toEqual(["2026-10-01T08:00"]);
	});

	it("treats a date-only minimum as the start of that day in date-and-time mode", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-10T09:00",
			min: "2026-11-10",
		});
		await open();
		type(segment("Hours"), "0");

		expect(changes).toEqual(["2026-11-10T00:00"]);
	});

	it("treats a date-only maximum as the end of that day in date-and-time mode", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-20T09:00",
			max: "2026-11-20",
		});
		await open();
		type(segment("Hours"), "23");
		type(segment("Minutes"), "59");

		expect(changes).toEqual(["2026-11-20T23:00", "2026-11-20T23:59"]);
	});

	it("writes a date without a time in date-only mode when the minimum carries a time", async () => {
		const { changes } = renderPicker({
			mode: "date",
			initial: "2026-11-20",
			min: "2026-11-13T10:00",
		});
		await open();
		click(dayButton(13));

		expect(changes).toEqual(["2026-11-13"]);
	});

	it("writes a date without a time in date-only mode when the maximum carries a time", async () => {
		const { changes } = renderPicker({
			mode: "date",
			initial: "2026-11-10",
			max: "2026-11-20T10:00",
		});
		await open();
		click(dayButton(20));

		expect(changes).toEqual(["2026-11-20"]);
	});

	it("ignores an impossible minimum or maximum", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-15T10:00",
			min: "2026-13-45T00:00",
			max: "not a date",
		});
		await open();
		click(dayButton(1));
		click(dayButton(30));

		expect(changes).toEqual(["2026-11-01T10:00", "2026-11-30T10:00"]);
	});

	it("leaves a stored value outside the range as stored until the user edits it", async () => {
		const { changes } = renderPicker({
			initial: "2026-11-25T10:00",
			max: "2026-11-20T18:00",
		});

		expect(shown()).toBe("Nov 25, 2026, 10:00");
		expect(changes).toEqual([]);
		await open();
		type(segment("Minutes"), "15");
		expect(changes).toEqual(["2026-11-20T18:00"]);
	});
});

describe("DateTimePicker clearing", () => {
	it("empties the value from the clear button and returns focus to the trigger", () => {
		const { changes } = renderPicker({
			initial: "2026-11-13T10:00",
			clearable: true,
		});
		const clear = clearIcon();

		expect(clear?.getAttribute("aria-label")).toBe("Clear date and time");
		click(clearIconOrThrow());
		expect(changes).toEqual([""]);
		expect(shown()).toBe("Pick a date and time");
		expect(document.activeElement).toBe(trigger());
		expect(clearIcon()).toBeNull();
	});

	it("names the clear button for a date in date-only mode", () => {
		renderPicker({ mode: "date", initial: "2026-11-13", clearable: true });

		expect(clearIcon()?.getAttribute("aria-label")).toBe("Clear date");
	});

	it("empties the value from the Clear button in the popup", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		click(footerButton("Clear"));

		expect(changes).toEqual([""]);
		expect(shown()).toBe("Pick a date and time");
	});

	it("shows no clear button unless clearable", () => {
		renderPicker({ initial: "2026-11-13T10:00" });

		expect(clearIcon()).toBeNull();
	});

	it("shows no clear button when disabled", () => {
		renderPicker({
			initial: "2026-11-13T10:00",
			clearable: true,
			disabled: true,
		});

		expect(clearIcon()).toBeNull();
		expect(trigger().disabled).toBe(true);
	});
});

describe("DateTimePicker keyboard entry", () => {
	it("steps the hour up and down with the arrow keys", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		press(segment("Hours"), "ArrowUp");
		press(segment("Hours"), "ArrowDown");
		press(segment("Hours"), "ArrowDown");

		expect(changes).toEqual([
			"2026-11-13T11:00",
			"2026-11-13T10:00",
			"2026-11-13T09:00",
		]);
	});

	it("wraps the hour from 23 to 00 and from 00 to 23 without changing the day", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T23:00" });
		await open();
		press(segment("Hours"), "ArrowUp");
		press(segment("Hours"), "ArrowDown");

		expect(changes).toEqual(["2026-11-13T00:00", "2026-11-13T23:00"]);
	});

	it("wraps the minute from 59 to 00 without carrying into the hour", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:59" });
		await open();
		press(segment("Minutes"), "ArrowUp");

		expect(changes).toEqual(["2026-11-13T10:00"]);
	});

	it("starts from zero when stepping an empty segment", async () => {
		const { changes } = renderPicker();
		await open();
		press(segment("Hours"), "ArrowUp");

		expect(changes).toEqual(["2026-11-13T01:00"]);
	});

	it("writes typed digits and ignores non-digits", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		type(segment("Hours"), "1a4");

		expect(changes).toEqual(["2026-11-13T14:00"]);
	});

	it("refuses an hour above 23 and a minute above 59", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:20" });
		await open();
		type(segment("Hours"), "24");
		type(segment("Minutes"), "75");

		expect(changes).toEqual([]);
		expect(shown()).toBe("Nov 13, 2026, 10:20");
	});

	it("limits a segment to two digits", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		type(segment("Minutes"), "123");

		expect(changes).toEqual(["2026-11-13T10:12"]);
	});

	it("restores the stored time in a segment after a refused entry loses focus", async () => {
		renderPicker({ initial: "2026-11-13T10:20" });
		await open();
		const minutes = segment("Minutes");
		type(minutes, "75");
		expect(minutes.value).toBe("75");
		act(() => {
			minutes.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});

		expect(minutes.value).toBe("20");
	});

	it("moves the day focus with the arrow keys and picks the focused day", async () => {
		const { changes } = renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		const focused = rovingDay();
		expect(focused.textContent).toBe("13");
		act(() => focused.focus());
		press(focused, "ArrowRight");
		const next = rovingDay();
		expect(next.textContent).toBe("14");
		click(next);

		expect(changes).toEqual(["2026-11-14T10:00"]);
	});

	it("exposes the segments inside a group labelled Time", async () => {
		renderPicker({ initial: "2026-11-13T10:00" });
		await open();
		const group = popup().querySelector('[role="group"]');
		const label = document.getElementById(
			group?.getAttribute("aria-labelledby") ?? "",
		);

		expect(label?.textContent).toBe("Time");
		expect(group?.querySelectorAll("input")).toHaveLength(2);
	});
});
