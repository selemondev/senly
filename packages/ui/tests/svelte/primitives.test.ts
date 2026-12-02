import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createRawSnippet } from "svelte";
import { describe, expect, it, vi } from "vitest";

import Badge from "../../src/svelte/components/badge.svelte";
import Button from "../../src/svelte/components/button.svelte";
import Input from "../../src/svelte/components/input.svelte";
import Switch from "../../src/svelte/components/switch.svelte";
import { tooltipPosition } from "../../src/svelte/components/tooltip-position.js";
import { buttonVariants } from "../../src/svelte/components/variants.js";
import ChartFixture from "./fixtures/chart-fixture.svelte";
import SelectFixture from "./fixtures/select-fixture.svelte";
import ToggleGroupFixture from "./fixtures/toggle-group-fixture.svelte";

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

const selectRingCss = readFileSync(
	join(import.meta.dirname, "../../src/svelte/select.css"),
	"utf8",
).replace(/:where\((.+)\) \{/g, "$1 {");

describe("Button", () => {
	it("renders Base UI's button attributes and the variant classes", () => {
		render(Button, {
			variant: "outline",
			size: "sm",
			class: "consumer-class",
			children: text("Go"),
		});
		const button = screen.getByRole("button", { name: "Go" });

		expect(button.getAttribute("type")).toBe("button");
		expect(button.getAttribute("tabindex")).toBe("0");
		expect(button.dataset.slot).toBe("button");
		expect(button.dataset.variant).toBe("outline");
		expect(button.dataset.size).toBe("sm");
		expect(button.className).toBe(
			"senly-button senly-button--outline senly-button--size-sm consumer-class",
		);
	});

	it("marks a disabled button with disabled and data-disabled", () => {
		render(Button, { disabled: true, children: text("Go") });
		const button = screen.getByRole("button", { name: "Go" });

		expect(button.hasAttribute("disabled")).toBe(true);
		expect(button.dataset.disabled).toBe("");
		expect(button.hasAttribute("aria-disabled")).toBe(false);
	});

	it("keeps a focusable disabled button in the tab order but blocks clicks", async () => {
		const onclick = vi.fn();
		render(Button, {
			disabled: true,
			focusableWhenDisabled: true,
			onclick,
			children: text("Go"),
		});
		const button = screen.getByRole("button", { name: "Go" });

		expect(button.hasAttribute("disabled")).toBe(false);
		expect(button.getAttribute("aria-disabled")).toBe("true");
		expect(button.dataset.disabled).toBe("");
		await userEvent.click(button);
		expect(onclick).not.toHaveBeenCalled();
	});

	it("builds the same class list as @senly/ui's buttonVariants", () => {
		expect(buttonVariants()).toBe(
			"senly-button senly-button--default senly-button--size-default",
		);
	});
});

describe("Badge", () => {
	it("renders a span with the variant class and data attributes", () => {
		render(Badge, { variant: "secondary", children: text("Paid") });
		const badge = screen.getByText("Paid").parentElement;

		expect(badge?.tagName).toBe("SPAN");
		expect(badge?.dataset.slot).toBe("badge");
		expect(badge?.dataset.variant).toBe("secondary");
		expect(badge?.className).toBe("senly-badge senly-badge--secondary");
	});
});

describe("Input", () => {
	it("renders a text input with the input class", () => {
		render(Input, { placeholder: "Email", class: "consumer-class" });
		const input = screen.getByPlaceholderText("Email");

		expect(input.getAttribute("type")).toBe("text");
		expect(input.dataset.slot).toBe("input");
		expect(input.className).toBe("senly-input consumer-class");
	});
});

describe("Switch", () => {
	it("toggles Base UI's data-checked and data-unchecked on the root and thumb", async () => {
		const onCheckedChange = vi.fn();
		render(Switch, { "aria-label": "Alerts", onCheckedChange });
		const control = screen.getByRole("switch", { name: "Alerts" });
		const thumb = control.querySelector(".senly-switch__thumb");

		expect(control.className).toBe("senly-switch");
		expect(control.dataset.slot).toBe("switch");
		expect(control.getAttribute("aria-checked")).toBe("false");
		expect(control.hasAttribute("data-unchecked")).toBe(true);
		expect(thumb?.getAttribute("data-slot")).toBe("switch-thumb");

		await userEvent.click(control);

		expect(onCheckedChange).toHaveBeenCalledWith(true);
		expect(control.getAttribute("aria-checked")).toBe("true");
		expect(control.hasAttribute("data-checked")).toBe(true);
		expect(control.hasAttribute("data-unchecked")).toBe(false);
		expect(thumb?.hasAttribute("data-checked")).toBe(true);
	});

	it("does not toggle when disabled", async () => {
		render(Switch, { "aria-label": "Alerts", disabled: true });
		const control = screen.getByRole("switch", { name: "Alerts" });

		expect(control.dataset.disabled).toBe("");
		await userEvent.click(control);
		expect(control.getAttribute("aria-checked")).toBe("false");
	});
});

describe("ToggleGroup", () => {
	it("renders toggle buttons with aria-pressed and data-pressed", () => {
		render(ToggleGroupFixture, { value: ["7d"] });
		const group = screen.getByRole("group", { name: "Range" });
		const [week, month, quarter] = screen.getAllByRole("button");

		expect(group.className).toBe("senly-toggle-group");
		expect(group.dataset.orientation).toBe("horizontal");
		expect(week?.className).toBe("senly-toggle-group__item");
		expect(week?.getAttribute("aria-pressed")).toBe("true");
		expect(week?.hasAttribute("data-pressed")).toBe(true);
		expect(month?.getAttribute("aria-pressed")).toBe("false");
		expect(month?.hasAttribute("data-pressed")).toBe(false);
		expect(quarter?.hasAttribute("disabled")).toBe(true);
	});

	it("keeps one pressed item unless multiple is set", async () => {
		render(ToggleGroupFixture, { value: ["7d"] });
		const output = screen.getByTestId("selected");

		await userEvent.click(screen.getByRole("button", { name: "30 days" }));
		expect(output.textContent).toBe("30d");

		await userEvent.click(screen.getByRole("button", { name: "30 days" }));
		expect(output.textContent).toBe("");
	});

	it("accumulates pressed items in multiple mode", async () => {
		render(ToggleGroupFixture, { value: ["7d"], multiple: true });

		await userEvent.click(screen.getByRole("button", { name: "30 days" }));
		expect(screen.getByTestId("selected").textContent).toBe("7d,30d");
	});
});

describe("Select", () => {
	it("renders a combobox trigger with the selected label", () => {
		render(SelectFixture, { value: "t-kash" });
		const trigger = screen.getByRole("combobox", { name: "Network" });

		expect(trigger.className).toBe("senly-select-trigger consumer-class");
		expect(trigger.dataset.slot).toBe("select-trigger");
		expect(trigger.dataset.size).toBe("default");
		expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(trigger.hasAttribute("data-popup-open")).toBe(false);
		expect(
			trigger.querySelector('[data-slot="select-value"]')?.textContent,
		).toBe("T-Kash");
		expect(trigger.querySelector(".senly-select-trigger__icon")).not.toBeNull();
	});

	it("shows the placeholder and the sm class when nothing is selected", () => {
		render(SelectFixture, { size: "sm", disabled: true });
		const trigger = screen.getByRole("combobox", { name: "Network" });
		const value = trigger.querySelector('[data-slot="select-value"]');

		expect(trigger.className).toContain("senly-select-trigger--size-sm");
		expect(trigger.dataset.disabled).toBe("");
		expect(trigger.getAttribute("tabindex")).toBe("-1");
		expect(value?.textContent).toBe("Choose a network");
		expect(value?.hasAttribute("data-placeholder")).toBe(true);
	});

	it("opens a listbox with Base UI's item attributes and selects an option", async () => {
		render(SelectFixture, { value: "mpesa" });
		const trigger = screen.getByRole("combobox", { name: "Network" });

		await userEvent.click(trigger);

		expect(trigger.hasAttribute("data-popup-open")).toBe(true);
		const listbox = await screen.findByRole("listbox");
		expect(listbox.className).toBe("senly-select");
		expect(listbox.dataset.slot).toBe("select-content");
		expect(listbox.parentElement?.className).toBe("senly-select__positioner");

		const selected = screen.getByRole("option", { name: "M-Pesa" });
		expect(selected.className).toBe("senly-select__item");
		expect(selected.hasAttribute("data-selected")).toBe(true);
		expect(
			selected.querySelector(".senly-select__item-indicator"),
		).not.toBeNull();

		const other = screen.getByRole("option", { name: "T-Kash" });
		expect(other.querySelector(".senly-select__item-indicator")).toBeNull();

		await userEvent.click(other);
		expect(screen.getByTestId("selected").textContent).toBe("t-kash");
	});

	it("marks every option's aria-selected like Base UI", async () => {
		render(SelectFixture, { value: "mpesa" });
		await userEvent.click(screen.getByRole("combobox", { name: "Network" }));

		const selected = await screen.findByRole("option", { name: "M-Pesa" });
		const other = screen.getByRole("option", { name: "T-Kash" });
		expect(selected.getAttribute("aria-selected")).toBe("true");
		expect(other.getAttribute("aria-selected")).toBe("false");
	});

	it("rings the keyboard-highlighted option but not a hovered one", async () => {
		const style = document.createElement("style");
		style.textContent = selectRingCss;
		document.head.append(style);
		render(SelectFixture, { value: "mpesa" });
		const trigger = screen.getByRole("combobox", { name: "Network" });

		trigger.focus();
		await userEvent.keyboard("{Enter}");
		const listbox = await screen.findByRole("listbox");
		await userEvent.keyboard("{ArrowDown}");

		const second = screen.getByRole("option", { name: "T-Kash" });
		expect(second.hasAttribute("data-highlighted")).toBe(true);
		expect(trigger.getAttribute("aria-activedescendant")).toBe(second.id);
		expect(listbox.hasAttribute("data-keyboard-nav")).toBe(true);
		expect(getComputedStyle(second).outlineStyle).toBe("solid");
		expect(getComputedStyle(second).outlineWidth).toBe("2px");
		expect(getComputedStyle(second).outlineOffset).toBe("-2px");

		const first = screen.getByRole("option", { name: "M-Pesa" });
		await userEvent.hover(first);
		expect(first.hasAttribute("data-highlighted")).toBe(true);
		expect(listbox.hasAttribute("data-keyboard-nav")).toBe(false);
		expect(getComputedStyle(first).outlineStyle).not.toBe("solid");
		style.remove();
	});
});

describe("Chart", () => {
	it("writes series colours as --color-* variables and renders the tooltip content", () => {
		const { container } = render(ChartFixture, { x: 20, y: 30 });
		const chart = container.querySelector('[data-slot="chart"]');
		const tooltip = container.querySelector<HTMLElement>(
			'[data-slot="chart-tooltip"]',
		);

		expect(chart?.className).toBe("senly-chart");
		expect(chart?.getAttribute("role")).toBe("img");
		expect(chart?.getAttribute("style")).toContain("--color-calls: red;");
		expect(chart?.getAttribute("style")).not.toContain("--color-bytes");
		expect(chart?.getAttribute("style")).toContain("height: 200px");
		expect(tooltip?.style.transform).toBe("translate(30px, 40px)");
		expect(
			container.querySelector(".senly-chart__tooltip-label")?.textContent,
		).toBe("Mon");
		expect(
			container.querySelector(".senly-chart__tooltip-value")?.textContent,
		).toBe("5");
	});

	it("places the tooltip like recharts, flipping before it overflows", () => {
		expect(tooltipPosition(20, 100, 300, 10)).toBe(30);
		expect(tooltipPosition(250, 100, 300, 10)).toBe(140);
		expect(tooltipPosition(50, 100, 120, 10)).toBe(0);
	});
});
