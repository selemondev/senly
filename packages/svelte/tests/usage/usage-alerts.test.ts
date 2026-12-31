import type { UsageMeter } from "@senly/billing-core";
import { UsageAlerts as ReactUsageAlerts } from "@senly/react";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";

import UsageAlerts, {
	type UsageAlertsProps,
	type UsageAlertsValue,
} from "../../src/components/usage/UsageAlerts.svelte";
import { expectNoAxeViolations } from "../a11y";
import { domTree, renderReact, renderSvelte } from "./parity";

const meters: UsageMeter[] = [
	{ id: "api", name: "API calls", used: 4200, limit: 10000, unit: "calls" },
	{ id: "seats", name: "Seats", used: 9, limit: 10, unit: "seats" },
	{ id: "storage", name: "Storage", used: 130, limit: 100, unit: "GB" },
	{ id: "builds", name: "Builds", used: 12, unit: "builds" },
];

const saved: UsageAlertsValue = {
	rules: {
		api: { thresholds: [50, 80], custom: 40, stopAtLimit: true },
		seats: { thresholds: [100], custom: 95, stopAtLimit: false },
	},
	channels: ["email"],
};

async function both({ class: className, ...props }: UsageAlertsProps) {
	const react = await renderReact(
		createElement(ReactUsageAlerts, { ...props, className }),
	);
	const svelte = await renderSvelte(UsageAlerts, {
		...props,
		class: className,
	});
	return { react, svelte };
}

function tree(host: HTMLElement) {
	const copy = document.createElement("div");
	copy.append(...Array.from(host.childNodes, (node) => node.cloneNode(true)));
	for (const label of copy.querySelectorAll(".senly-usage-alerts__cap-label")) {
		label.removeAttribute("id");
		for (const node of Array.from(label.childNodes)) {
			if (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim())
				node.remove();
		}
	}
	const dom = domTree(copy, {
		ignoreSelectors: [".senly-switch", 'input[type="checkbox"]'],
		ignoreAttributesOn: { "[data-slot='toggle']": ["id"] },
	});
	return { dom, text: copy.textContent };
}

async function expectParity(props: UsageAlertsProps) {
	const { react, svelte } = await both(props);
	expect(tree(svelte)).toEqual(tree(react));
	await expectNoAxeViolations(react);
	await expectNoAxeViolations(svelte);
	return { react, svelte };
}

describe("UsageAlerts parity", () => {
	it("matches the default render", async () => {
		await expectParity({ meters });
	});

	it("matches a saved value with reached thresholds and a hard cap", async () => {
		await expectParity({ meters, defaultValue: saved });
	});

	it("matches the empty state when no meter has a limit", async () => {
		await expectParity({
			meters: [{ id: "x", name: "X", used: 1, unit: "u" }],
		});
		await expectParity({ meters: [] });
	});

	it("matches hidden channels, a single channel, and the missing-channel warning", async () => {
		await expectParity({ meters, channels: [] });
		await expectParity({ meters, channels: ["email"], onSave: () => {} });
	});

	it("matches without custom or hard cap and with other presets", async () => {
		await expectParity({
			meters,
			defaultValue: saved,
			allowCustom: false,
			allowStopAtLimit: false,
			presets: [25, 75, 90],
		});
	});

	it("matches label overrides, a number formatter and a class", async () => {
		await expectParity({
			meters,
			defaultValue: saved,
			onSave: () => {},
			formatNumber: (n) => `#${n}`,
			class: "extra",
			labels: {
				title: "Alertes",
				description: "Recevez une notification.",
				thresholds: "Seuils pour {meter}",
				alertAt: "Alerte à",
				custom: "Autre",
				customName: "Seuil pour {meter}",
				reached: "atteint",
				used: "{percent} % utilisé",
				stopAtLimit: "Bloquer",
				stopOnNote: "Bloqué à {limit} {unit}.",
				stopOffNote: "Continue après {limit} {unit}.",
				channels: "Par",
				sms: "Texto",
				email: "Courriel",
				save: "Enregistrer",
				cancel: "Annuler",
			},
		});
	});

	it("matches the clean footer, unsaved changes and an invalid custom value", async () => {
		const props: UsageAlertsProps = {
			meters,
			defaultValue: saved,
			onSave: () => {},
		};
		const { react, svelte } = await expectParity(props);
		const user = userEvent.setup();

		await act(() => user.click(within(react, "API calls", "80%")));
		await user.click(within(svelte, "API calls", "80%"));
		expect(tree(svelte)).toEqual(tree(react));

		await act(() => user.type(customInput(react, "Seats"), "x"));
		await user.type(customInput(svelte, "Seats"), "x");
		expect(tree(svelte)).toEqual(tree(react));
	});

	it.each([
		["saving", () => new Promise<void>(() => {})],
		["saved", () => Promise.resolve()],
		["error", () => Promise.reject(new Error("offline"))],
	] as const)("matches the %s footer", async (status, onSave) => {
		const { react, svelte } = await both({
			meters,
			defaultValue: saved,
			onSave,
		});
		const user = userEvent.setup();
		for (const host of [react, svelte]) {
			const run = async () => {
				await user.click(within(host, "Seats", "50%"));
				await user.click(button(host, "Save"));
			};
			await (host === react ? act(run) : run());
		}
		await tick();
		expect(svelte.querySelector("footer")?.dataset.status).toBe(status);
		expect(tree(svelte)).toEqual(tree(react));
	});
});

function within(host: HTMLElement, meter: string, chip: string) {
	const group = host.querySelector(
		`[aria-label="Alert thresholds for ${meter}"]`,
	);
	const found = Array.from(group?.querySelectorAll("button") ?? []).find(
		(element) => element.querySelector("span")?.textContent === chip,
	);
	if (!found) throw new Error(`No ${chip} chip for ${meter}`);
	return found;
}

function customInput(host: HTMLElement, meter: string) {
	const input = host.querySelector<HTMLInputElement>(
		`input[aria-label="Custom threshold for ${meter}, in percent"]`,
	);
	if (!input) throw new Error(`No custom input for ${meter}`);
	return input;
}

function button(host: HTMLElement, name: string) {
	const found = Array.from(host.querySelectorAll("button")).find(
		(element) => element.textContent?.trim() === name,
	);
	if (!found) throw new Error(`No ${name} button`);
	return found;
}

describe("UsageAlerts behaviour", () => {
	it("toggles thresholds and drops a rule that becomes empty", async () => {
		const onChange = vi.fn();
		render(UsageAlerts, { meters, onChange });
		const user = userEvent.setup();
		const chip = within(document.body, "API calls", "80%");

		await user.click(chip);
		expect(chip.getAttribute("aria-pressed")).toBe("true");
		expect(onChange).toHaveBeenLastCalledWith({
			rules: { api: { thresholds: [80], custom: null, stopAtLimit: false } },
			channels: [],
		});

		await user.click(within(document.body, "API calls", "50%"));
		expect(onChange).toHaveBeenLastCalledWith({
			rules: {
				api: { thresholds: [50, 80], custom: null, stopAtLimit: false },
			},
			channels: [],
		});

		await user.click(within(document.body, "API calls", "50%"));
		await user.click(chip);
		expect(chip.getAttribute("aria-pressed")).toBe("false");
		expect(onChange).toHaveBeenLastCalledWith({ rules: {}, channels: [] });
	});

	it("marks reached presets with their tone and an accessible note", () => {
		render(UsageAlerts, { meters });
		const reached = within(document.body, "Seats", "80%");
		expect(reached.dataset.tone).toBe("warning");
		expect(reached.textContent).toBe("80%, reached");
		expect(within(document.body, "Seats", "100%").dataset.tone).toBeUndefined();
	});

	it("validates the custom threshold and blocks saving while it is invalid", async () => {
		const onChange = vi.fn();
		render(UsageAlerts, {
			meters,
			defaultValue: saved,
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();
		const input = customInput(document.body, "API calls");

		await user.clear(input);
		expect(onChange).toHaveBeenLastCalledWith({
			rules: { ...saved.rules, api: { ...saved.rules.api!, custom: null } },
			channels: ["email"],
		});

		await user.type(input, "0");
		expect(input.getAttribute("aria-invalid")).toBe("true");
		const error = screen.getByText("Enter a whole number from 1 to 100.");
		expect(input.getAttribute("aria-describedby")).toBe(error.id);
		expect(button(document.body, "Save").getAttribute("aria-disabled")).toBe(
			"true",
		);

		await user.tab();
		expect(input.value).toBe("0");
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).not.toBeNull();

		await user.clear(input);
		await user.type(input, "075");
		expect(input.hasAttribute("aria-invalid")).toBe(false);
		expect(onChange).toHaveBeenLastCalledWith({
			rules: { ...saved.rules, api: { ...saved.rules.api!, custom: 75 } },
			channels: ["email"],
		});
		expect(button(document.body, "Save").getAttribute("aria-disabled")).toBe(
			"false",
		);

		await user.tab();
		expect(input.value).toBe("75");
	});

	it("toggles the hard cap and updates its note", async () => {
		const onChange = vi.fn();
		render(UsageAlerts, { meters, onChange });
		const user = userEvent.setup();
		const toggle = screen.getAllByRole("switch")[0]!;
		const note = document.getElementById(
			toggle.getAttribute("aria-describedby")!,
		)!;
		expect(note.textContent?.trim()).toBe(
			"Usage can continue past 10,000 calls.",
		);

		await user.click(screen.getAllByText("Stop at limit")[0]!);
		expect(onChange).toHaveBeenLastCalledWith({
			rules: { api: { thresholds: [], custom: null, stopAtLimit: true } },
			channels: [],
		});
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		expect(note.textContent?.trim()).toBe(
			"Usage stops at 10,000 calls until the limit resets.",
		);
	});

	it("keeps an old SMS choice available until its removal is saved", async () => {
		const onSave = vi.fn();
		render(UsageAlerts, {
			meters,
			defaultValue: { rules: {}, channels: ["sms", "email"] },
			onSave,
		});
		const user = userEvent.setup();
		const sms = screen.getByRole("button", { name: "SMS" });
		await user.click(sms);
		expect(sms.getAttribute("aria-pressed")).toBe("false");
		await user.click(button(document.body, "Save"));
		expect(onSave).toHaveBeenCalledWith({ rules: {}, channels: ["email"] });
		await vi.waitFor(() =>
			expect(screen.queryByRole("button", { name: "SMS" })).toBeNull(),
		);
	});

	it("toggles channels and warns when none is chosen", async () => {
		const onChange = vi.fn();
		render(UsageAlerts, {
			meters,
			channels: ["sms", "email"],
			defaultValue: saved,
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();
		const email = screen.getByRole("button", { name: "Email" });

		await user.click(email);
		expect(onChange).toHaveBeenLastCalledWith({ ...saved, channels: [] });
		const warning = screen.getByText("Choose at least one channel.");
		const channels = screen.getByRole("group", { name: "Notify by" });
		expect(channels.getAttribute("aria-describedby")).toBe(warning.id);
		const save = button(document.body, "Save");
		expect(save.getAttribute("aria-describedby")).toBe(warning.id);
		expect(save.getAttribute("aria-disabled")).toBe("true");

		await user.click(screen.getByRole("button", { name: "SMS" }));
		expect(onChange).toHaveBeenLastCalledWith({ ...saved, channels: ["sms"] });
		expect(screen.queryByText("Choose at least one channel.")).toBeNull();
		expect(channels.hasAttribute("aria-describedby")).toBe(false);
	});

	it("saves the value, then treats it as clean", async () => {
		let resolve = () => {};
		const onSave = vi.fn(() => new Promise<void>((done) => (resolve = done)));
		render(UsageAlerts, { meters, defaultValue: saved, onSave });
		const user = userEvent.setup();
		const status = screen.getAllByRole("status").at(-1)!;
		expect(status.textContent?.trim()).toBe("");
		expect(button(document.body, "Save").getAttribute("aria-disabled")).toBe(
			"true",
		);

		await user.click(within(document.body, "Storage", "100%"));
		expect(status.textContent?.trim()).toBe("Unsaved changes");
		expect(status.hasAttribute("data-dirty")).toBe(true);

		await user.click(button(document.body, "Save"));
		expect(onSave).toHaveBeenCalledWith({
			rules: {
				...saved.rules,
				storage: { thresholds: [100], custom: null, stopAtLimit: false },
			},
			channels: ["email"],
		});
		expect(status.textContent?.trim()).toBe("Saving…");
		expect(button(document.body, "Save").getAttribute("aria-busy")).toBe(
			"true",
		);
		expect(button(document.body, "Cancel").getAttribute("aria-disabled")).toBe(
			"true",
		);

		resolve();
		await vi.waitFor(() => expect(status.textContent?.trim()).toBe("Saved"));
		expect(status.hasAttribute("data-dirty")).toBe(false);
		expect(button(document.body, "Save").getAttribute("aria-disabled")).toBe(
			"true",
		);

		await user.click(within(document.body, "Storage", "50%"));
		expect(status.textContent?.trim()).toBe("Unsaved changes");
	});

	it("reports a failed save and returns to idle on the next change", async () => {
		render(UsageAlerts, {
			meters,
			defaultValue: saved,
			onSave: () => Promise.reject(new Error("offline")),
		});
		const user = userEvent.setup();
		const status = screen.getAllByRole("status").at(-1)!;

		await user.click(within(document.body, "Storage", "100%"));
		await user.click(button(document.body, "Save"));
		await vi.waitFor(() =>
			expect(status.textContent?.trim()).toBe("Could not save. Try again."),
		);

		await user.click(within(document.body, "Storage", "50%"));
		expect(status.textContent?.trim()).toBe("Unsaved changes");
	});

	it("cancels back to the clean value and drops a half-typed custom value", async () => {
		const onChange = vi.fn();
		render(UsageAlerts, {
			meters,
			defaultValue: saved,
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();

		await user.click(within(document.body, "API calls", "100%"));
		await user.type(customInput(document.body, "Seats"), "9");
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).not.toBeNull();

		await user.click(button(document.body, "Cancel"));
		expect(onChange).toHaveBeenLastCalledWith(saved);
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).toBeNull();
		expect(customInput(document.body, "Seats").value).toBe("95");
		expect(
			within(document.body, "API calls", "100%").getAttribute("aria-pressed"),
		).toBe("false");
		expect(screen.getAllByRole("status").at(-1)!.textContent?.trim()).toBe("");
	});
});

describe("UsageAlerts value binding", () => {
	it("writes changes to a bound value", async () => {
		let bound: UsageAlertsValue | undefined = saved;
		render(UsageAlerts, {
			meters,
			channels: ["sms", "email"],
			get value() {
				return bound;
			},
			set value(next) {
				bound = next;
			},
		});
		const user = userEvent.setup();

		await user.click(screen.getByRole("button", { name: "SMS" }));
		expect(bound).toEqual({ ...saved, channels: ["email", "sms"] });
	});

	it("keeps a change made here unsaved when the host echoes it back", async () => {
		const onChange = vi.fn();
		const { rerender } = render(UsageAlerts, {
			meters,
			value: saved,
			channels: ["email", "telegram"],
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();

		await user.click(within(document.body, "API calls", "100%"));
		await rerender({ value: onChange.mock.lastCall![0] });
		const telegram = screen.getByRole("button", { name: "Telegram" });
		await user.click(telegram);
		expect(onChange.mock.lastCall![0].channels).toEqual(["email", "telegram"]);
		await rerender({ value: onChange.mock.lastCall![0] });
		expect(telegram.getAttribute("aria-pressed")).toBe("true");
		expect(screen.getAllByRole("status").at(-1)!.textContent?.trim()).toBe(
			"Unsaved changes",
		);
		await rerender({ value: saved });
		expect(telegram.getAttribute("aria-pressed")).toBe("false");
	});

	it("takes a value the host replaces as the new clean state", async () => {
		const { rerender } = render(UsageAlerts, {
			meters,
			value: saved,
			onSave: () => {},
		});
		const user = userEvent.setup();
		await user.type(customInput(document.body, "Seats"), "9");
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).not.toBeNull();

		const loaded: UsageAlertsValue = { rules: {}, channels: ["sms"] };
		await rerender({ value: loaded });
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).toBeNull();
		expect(customInput(document.body, "Seats").value).toBe("");
		expect(screen.getAllByRole("status").at(-1)!.textContent?.trim()).toBe("");
		expect(
			screen.getByRole("button", { name: "SMS" }).getAttribute("aria-pressed"),
		).toBe("true");
	});

	it("starts from defaultValue when no value is given", async () => {
		render(UsageAlerts, { meters, defaultValue: saved });
		expect(
			screen
				.getByRole("button", { name: "Email" })
				.getAttribute("aria-pressed"),
		).toBe("true");
		expect(customInput(document.body, "API calls").value).toBe("40");
	});

	it("keeps the first change unsaved when the host starts passing the emitted value", async () => {
		const onChange = vi.fn();
		const { rerender } = render(UsageAlerts, {
			meters,
			defaultValue: saved,
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();

		await user.click(within(document.body, "API calls", "100%"));
		await rerender({ value: onChange.mock.lastCall![0] });
		expect(
			within(document.body, "API calls", "100%").getAttribute("aria-pressed"),
		).toBe("true");
		expect(screen.getAllByRole("status").at(-1)!.textContent?.trim()).toBe(
			"Unsaved changes",
		);
	});

	it("takes a value the host changes on the way back as the new clean state", async () => {
		const onChange = vi.fn();
		const { rerender } = render(UsageAlerts, {
			meters,
			value: saved,
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();

		await user.click(within(document.body, "API calls", "100%"));
		await rerender({
			value: { ...onChange.mock.lastCall![0], channels: ["sms"] },
		});
		expect(
			within(document.body, "API calls", "100%").getAttribute("aria-pressed"),
		).toBe("true");
		expect(screen.getAllByRole("status").at(-1)!.textContent?.trim()).toBe("");
	});

	it("returns to the value it started with when the host stops passing value", async () => {
		const onChange = vi.fn();
		const { rerender } = render(UsageAlerts, {
			meters,
			value: saved,
			onChange,
			onSave: () => {},
		});
		const user = userEvent.setup();

		await user.click(within(document.body, "API calls", "100%"));
		await rerender({ value: onChange.mock.lastCall![0] });
		await rerender({ value: undefined });
		expect(
			within(document.body, "API calls", "100%").getAttribute("aria-pressed"),
		).toBe("false");
	});

	it("resets the rows when the host passes value again after leaving it unset", async () => {
		const { rerender } = render(UsageAlerts, {
			meters,
			value: saved,
			onSave: () => {},
		});
		const user = userEvent.setup();
		await rerender({ value: undefined });
		await user.type(customInput(document.body, "Seats"), "9");
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).not.toBeNull();

		await rerender({ value: saved });
		expect(
			screen.queryByText("Enter a whole number from 1 to 100."),
		).toBeNull();
		expect(customInput(document.body, "Seats").value).toBe("95");
	});
});
