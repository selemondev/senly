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
		const { host } = renderAlerts({
			value: saved,
			channels: ["email", "telegram"],
			onChange,
		});
		click(chip("API calls", "100%"));
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe(
			"false",
		);
		const telegram = host.querySelector<HTMLButtonElement>(
			'button[title="Telegram"]',
		)!;
		click(telegram);
		expect(onChange).toHaveBeenLastCalledWith({
			...saved,
			channels: ["email", "telegram"],
		});
		expect(telegram.getAttribute("aria-pressed")).toBe("false");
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

describe("UsageAlerts channel choices", () => {
	const button = (name: string) =>
		Array.from(document.querySelectorAll("button")).find(
			(item) => item.textContent?.trim() === name,
		);

	it("offers only Email by default and follows explicit channel changes", () => {
		const { host, rerender } = renderAlerts({});
		const choices = () =>
			Array.from(
				host.querySelectorAll(".senly-usage-alerts__channels button"),
				(item) => item.textContent?.trim(),
			);
		expect(choices()).toEqual(["Email"]);
		rerender({ channels: ["sms", "email", "sms"] });
		expect(choices()).toEqual(["SMS", "Email"]);
		rerender({ channels: [] });
		expect(choices()).toEqual([]);
	});

	it("keeps a saved SMS choice through cancellation and a failed removal until retry succeeds", async () => {
		const onSave = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue(undefined);
		renderAlerts({
			defaultValue: { rules: {}, channels: ["sms", "email"] },
			onSave,
		});
		click(button("SMS")!);
		click(button("Cancel")!);
		expect(button("SMS")?.getAttribute("aria-pressed")).toBe("true");
		click(button("SMS")!);
		await act(async () => button("Save")!.click());
		expect(statusText()).toBe("Could not save. Try again.");
		expect(button("SMS")?.getAttribute("aria-pressed")).toBe("false");
		await act(async () => button("Save")!.click());
		expect(onSave).toHaveBeenLastCalledWith({ rules: {}, channels: ["email"] });
		expect(button("SMS")).toBeUndefined();
	});

	it("keeps plugin changes made during a save until they are saved or cancelled", async () => {
		const pending = Promise.withResolvers<void>();
		renderAlerts({
			defaultValue: saved,
			channels: ["email", "telegram"],
			onSave: () => pending.promise,
		});
		click(chip("API calls", "100%"));
		click(button("Save")!);
		expect(statusText()).toBe("Saving…");
		click(button("Telegram")!);
		await act(async () => pending.resolve());
		expect(statusText()).toBe("Unsaved changes");
		expect(button("Telegram")?.getAttribute("aria-pressed")).toBe("true");
		click(button("Cancel")!);
		expect(button("Telegram")?.getAttribute("aria-pressed")).toBe("false");
		expect(chip("API calls", "100%").getAttribute("aria-pressed")).toBe("true");
	});
});

describe("UsageAlerts settings changes", () => {
	it("treats a meter named constructor as having no rule until edited", () => {
		const onChange = vi.fn();
		renderAlerts({
			meters: [
				{ id: "constructor", name: "Seats", used: 1, limit: 5, unit: "seats" },
			],
			onChange,
		});
		click(chip("Seats", "80%"));
		expect(onChange).toHaveBeenCalledWith({
			rules: {
				constructor: { thresholds: [80], custom: null, stopAtLimit: false },
			},
			channels: [],
		});
	});

	it("drops validation for custom thresholds that no longer have an input", () => {
		const props = {
			defaultValue: saved,
			channels: ["email", "sms"],
		} satisfies Partial<UsageAlertsProps>;
		const { host, rerender } = renderAlerts(props);
		const canSave = () =>
			host
				.querySelector(".senly-usage-alerts__actions button:last-child")
				?.getAttribute("aria-disabled") !== "true";
		click(
			host.querySelector<HTMLButtonElement>(
				".senly-usage-alerts__channels button:last-child",
			)!,
		);
		type(customInput("Seats"), "0");
		expect(canSave()).toBe(false);
		rerender({ ...props, meters: meters.slice(0, 1) });
		expect(canSave()).toBe(true);
		rerender(props);
		type(customInput("Seats"), "0");
		rerender({ ...props, allowCustom: false });
		expect(errorShown()).toBe(false);
		expect(canSave()).toBe(true);
		rerender(props);
		expect(customInput("Seats").value).toBe("95");
	});

	it("does not show a previous customer's save result on replacement", async () => {
		const pending = Promise.withResolvers<void>();
		const { host, rerender } = renderAlerts({
			defaultValue: saved,
			onSave: () => pending.promise,
		});
		click(chip("API calls", "100%"));
		click(
			host.querySelector<HTMLButtonElement>(
				".senly-usage-alerts__actions button:last-child",
			)!,
		);
		expect(statusText()).toBe("Saving…");
		rerender({ value: { rules: {}, channels: ["sms"] } });
		expect(statusText()).toBe("");
		await act(async () => pending.reject(new Error("offline")));
		expect(statusText()).toBe("");
	});
});
