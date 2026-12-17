import { NumberField as ReactNumberField } from "@senly/ui/react/number-field";
import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NumberField from "../../src/svelte/components/number-field.svelte";
import NumberFieldFixture from "./fixtures/number-field-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

const input = () => screen.getByPlaceholderText<HTMLInputElement>("Seats");
const output = () => screen.getByTestId("value").textContent;

describe("NumberField", () => {
	it.each([
		[
			"in range",
			{ defaultValue: 5, min: 0, max: 10 },
			{ value: 5, min: 0, max: 10 },
		],
		["at max", { defaultValue: 10, max: 10 }, { value: 10, max: 10 }],
		["disabled", { disabled: true }, { disabled: true }],
	] as const)(
		"matches the React DOM contract, %s",
		async (_, reactProps, props) => {
			const react = await renderReact(
				h(ReactNumberField, { placeholder: "Seats", ...reactProps }),
			);
			const { container } = render(NumberField, {
				placeholder: "Seats",
				...props,
			});

			expect(snapshot(container)).toEqual(snapshot(react));
			expect(
				container.querySelector<HTMLInputElement>(".senly-number-field__input")
					?.value,
			).toBe(
				react.querySelector<HTMLInputElement>(".senly-number-field__input")
					?.value,
			);
		},
	);

	it("steps with the buttons and disables the one at the bound", async () => {
		render(NumberFieldFixture, { value: 9 });
		const increase = screen.getByRole("button", { name: "Increase" });

		await userEvent.click(increase);
		expect(output()).toBe("10");
		expect(input().value).toBe("10");
		expect(increase.hasAttribute("disabled")).toBe(true);

		await userEvent.click(screen.getByRole("button", { name: "Decrease" }));
		expect(output()).toBe("9");
		expect(increase.hasAttribute("disabled")).toBe(false);
	});

	it("steps with the arrow keys, Shift for large steps, and clamps to the range", async () => {
		const onValueCommitted = vi.fn();
		render(NumberFieldFixture, { value: 5, max: 100, onValueCommitted });
		input().focus();

		await userEvent.keyboard("{ArrowUp}");
		expect(output()).toBe("6");
		expect(onValueCommitted).toHaveBeenLastCalledWith(6);
		await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
		expect(output()).toBe("16");
		await userEvent.keyboard("{End}");
		expect(output()).toBe("100");
		await userEvent.keyboard("{Home}");
		expect(output()).toBe("0");
		await userEvent.keyboard("{ArrowDown}");
		expect(output()).toBe("0");
	});

	it("parses typed text, rejects letters and formats on blur", async () => {
		const onValueCommitted = vi.fn();
		render(NumberFieldFixture, {
			value: null,
			max: 100000,
			format: { style: "decimal", useGrouping: true },
			onValueCommitted,
		});

		await userEvent.type(input(), "12a34");
		expect(input().value).toBe("1234");
		expect(output()).toBe("1234");

		await fireEvent.blur(input());
		expect(input().value).toBe("1,234");
		expect(onValueCommitted).toHaveBeenLastCalledWith(1234);
	});

	it("clears to null when the text is removed", async () => {
		render(NumberFieldFixture, { value: 5 });

		await userEvent.clear(input());
		expect(output()).toBe("");
	});

	it("ignores input when disabled", async () => {
		render(NumberFieldFixture, { value: 5, disabled: true });

		await userEvent.click(screen.getByRole("button", { name: "Increase" }));
		expect(output()).toBe("5");
		expect(input().disabled).toBe(true);
	});

	it("stops repeating when a second press starts before the first is released", async () => {
		render(NumberFieldFixture, { value: 0, max: 100 });
		const increase = screen.getByRole("button", { name: "Increase" });

		await fireEvent.pointerDown(increase, { button: 0, pointerType: "mouse" });
		await fireEvent.pointerDown(increase, { button: 0, pointerType: "mouse" });
		await fireEvent.pointerUp(window);
		const released = output();
		await new Promise((resolve) => setTimeout(resolve, 600));

		expect(released).toBe("2");
		expect(output()).toBe("2");
	});
});
