// @vitest-environment happy-dom
import type { UsageMeter } from "@senly/billing-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	UsageAlerts,
	type UsageAlertsProps,
	type UsageAlertsValue,
} from "../src/components/usage-alerts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const meters: UsageMeter[] = [
	{ id: "api", name: "API calls", used: 4200, limit: 10000, unit: "calls" },
	{ id: "seats", name: "Seats", used: 9, limit: 10, unit: "seats" },
];

const saved: UsageAlertsValue = {
	rules: {
		api: { thresholds: [50, 80], custom: 40, stopAtLimit: true },
		seats: { thresholds: [100], custom: 95, stopAtLimit: false },
	},
	channels: ["email"],
};

const invalidText = "Enter a whole number from 1 to 100.";

let root: Root | null = null;

function renderAlerts(props: Partial<UsageAlertsProps>) {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	const rerender = (next: Partial<UsageAlertsProps>) =>
		act(() =>
			root?.render(<UsageAlerts meters={meters} onSave={() => {}} {...next} />),
		);
	rerender(props);
	return { host, rerender };
}

function chip(meter: string, label: string) {
	const group = document.querySelector(
		`[aria-label="Alert thresholds for ${meter}"]`,
	);
	const found = Array.from(group?.querySelectorAll("button") ?? []).find(
		(element) => element.querySelector("span")?.textContent === label,
	);
	if (!found) throw new Error(`No ${label} chip for ${meter}`);
	return found;
}

function customInput(meter: string) {
	const input = document.querySelector<HTMLInputElement>(
		`input[aria-label="Custom threshold for ${meter}, in percent"]`,
	);
	if (!input) throw new Error(`No custom input for ${meter}`);
	return input;
}

function click(element: HTMLElement) {
	act(() => element.click());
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

function statusText() {
	return document
		.querySelector(".senly-usage-alerts__status")
		?.textContent?.trim();
}

function errorShown() {
	return document.body.textContent?.includes(invalidText) ?? false;
}

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("UsageAlerts value sync", () => {
	it("keeps an uncontrolled change unsaved", () => {
		const onChange = vi.fn();
		renderAlerts({ defaultValue: saved, onChange });
		click(chip("API calls", "100%"));
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe("true");
		expect(statusText()).toBe("Unsaved changes");
		expect(onChange).toHaveBeenCalledTimes(1);
	});

	it("takes a value the host replaces as the new clean state", () => {
		const { rerender } = renderAlerts({ value: saved });
		type(customInput("Seats"), "0");
		expect(errorShown()).toBe(true);

		rerender({ value: { rules: {}, channels: ["sms"] } });
		expect(errorShown()).toBe(false);
		expect(customInput("Seats").value).toBe("");
		expect(statusText()).toBe("");
	});

	it("keeps a change unsaved when the host echoes it back", () => {
		const onChange = vi.fn();
		const { rerender } = renderAlerts({ value: saved, onChange });
		click(chip("API calls", "100%"));
		rerender({ value: onChange.mock.lastCall?.[0], onChange });
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe("true");
		expect(statusText()).toBe("Unsaved changes");
	});

	it("keeps showing the host's value when the host ignores a change", () => {
		const onChange = vi.fn();
		renderAlerts({ value: saved, onChange });
		click(chip("API calls", "100%"));
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe(
			"false",
		);
		expect(statusText()).toBe("");
	});

	it("takes a value the host changes on the way back as the new clean state", () => {
		const onChange = vi.fn();
		const { rerender } = renderAlerts({ value: saved, onChange });
		click(chip("API calls", "100%"));
		const emitted: UsageAlertsValue = onChange.mock.lastCall?.[0];
		rerender({ value: { ...emitted, channels: ["sms"] }, onChange });
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe("true");
		expect(statusText()).toBe("");
	});

	it("keeps the first change unsaved when the host starts passing the emitted value", () => {
		const onChange = vi.fn();
		const { rerender } = renderAlerts({ defaultValue: saved, onChange });
		click(chip("API calls", "100%"));
		rerender({
			defaultValue: saved,
			value: onChange.mock.lastCall?.[0],
			onChange,
		});
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe("true");
		expect(statusText()).toBe("Unsaved changes");
	});

	it("returns to the value it started with when the host stops passing value", () => {
		const onChange = vi.fn();
		const { rerender } = renderAlerts({ value: saved, onChange });
		click(chip("API calls", "100%"));
		rerender({ value: onChange.mock.lastCall?.[0], onChange });
		rerender({ value: undefined, onChange });
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe(
			"false",
		);
	});

	it("resets the rows when the host passes value again after leaving it unset", () => {
		const { rerender } = renderAlerts({ value: saved });
		rerender({ value: undefined });
		type(customInput("Seats"), "0");
		expect(errorShown()).toBe(true);

		rerender({ value: saved });
		expect(errorShown()).toBe(false);
		expect(customInput("Seats").value).toBe("95");
	});
});

describe("UsageAlerts channels", () => {
	it("shows a saved channel that is not offered until its removal is saved", async () => {
		const onSave = vi.fn();
		const { host } = renderAlerts({
			defaultValue: { rules: {}, channels: ["sms", "email"] },
			onSave,
		});
		const find = (text: string) =>
			Array.from(host.querySelectorAll("button")).find(
				(element) => element.textContent?.trim() === text,
			);

		expect(find("SMS")?.getAttribute("aria-pressed")).toBe("true");
		click(find("SMS")!);
		expect(find("SMS")?.getAttribute("aria-pressed")).toBe("false");

		await act(async () => find("Save")!.click());
		expect(onSave).toHaveBeenCalledWith({ rules: {}, channels: ["email"] });
		expect(find("SMS")).toBeUndefined();
	});
});
