import { InputOTP as ReactInputOTP } from "@senly/ui/react/input-otp";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import InputOTP from "../../src/svelte/components/input-otp.svelte";
import InputOTPFixture from "./fixtures/input-otp-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("InputOTP", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(ReactInputOTP, {
				length: 3,
				value: "1",
				onChange: () => {},
				disabled: true,
			}),
		);
		const { container } = render(InputOTP, {
			length: 3,
			value: "1",
			disabled: true,
		});

		expect(snapshot(container)).toEqual(snapshot(react));
		expect(
			Array.from(container.querySelectorAll("input"), (input) => input.value),
		).toEqual(["1", "", ""]);
	});

	it("fills slots as the user types and moves focus forward", async () => {
		const onChange = vi.fn();
		render(InputOTP, { length: 3, onChange });
		const [first, second] = screen.getAllByRole("textbox");

		first?.focus();
		await userEvent.keyboard("4");
		expect(onChange).toHaveBeenLastCalledWith("4");
		expect(document.activeElement).toBe(second);

		await userEvent.keyboard("2");
		expect(onChange).toHaveBeenLastCalledWith("42");
	});

	it("moves back on Backspace from an empty slot and with the arrow keys", async () => {
		render(InputOTPFixture, { value: "1" });
		const [first, second] = screen.getAllByRole("textbox");

		second?.focus();
		await userEvent.keyboard("{Backspace}");
		expect(document.activeElement).toBe(first);

		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement).toBe(second);
	});

	it("spreads a pasted code across the slots", async () => {
		render(InputOTPFixture);
		screen.getAllByRole("textbox")[0]?.focus();

		await userEvent.paste("12 34 5");
		expect(screen.getByTestId("value").textContent).toBe("1234");
		expect(document.activeElement).toBe(screen.getAllByRole("textbox")[3]);
	});
});
