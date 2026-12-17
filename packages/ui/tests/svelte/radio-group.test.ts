import {
	RadioGroup as ReactRadioGroup,
	RadioGroupItem as ReactRadioGroupItem,
} from "@senly/ui/react/radio-group";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import FormLabelsFixture from "./fixtures/form-labels-fixture.svelte";
import LabelForFixture from "./fixtures/label-for-fixture.svelte";
import RadioGroupFixture from "./fixtures/radio-group-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("RadioGroup", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				ReactRadioGroup,
				{ defaultValue: "card", "aria-label": "Payment" },
				h(ReactRadioGroupItem, { value: "card", "aria-label": "Card" }),
				h(ReactRadioGroupItem, { value: "mpesa", "aria-label": "M-Pesa" }),
				h(ReactRadioGroupItem, {
					value: "bank",
					"aria-label": "Bank",
					disabled: true,
				}),
			),
		);
		const { container } = render(RadioGroupFixture);

		expect(snapshot(container)).toEqual(snapshot(react));
	});

	it("selects a radio on click and moves the indicator", async () => {
		render(RadioGroupFixture);
		const mpesa = screen.getByRole("radio", { name: "M-Pesa" });

		await userEvent.click(mpesa);
		expect(screen.getByTestId("value").textContent).toBe("mpesa");
		expect(mpesa.getAttribute("aria-checked")).toBe("true");
		expect(mpesa.querySelector(".senly-radio__indicator")).not.toBeNull();
		expect(
			screen
				.getByRole("radio", { name: "Card" })
				.querySelector(".senly-radio__indicator"),
		).toBeNull();
	});

	it("moves and selects with the arrow keys, skipping a disabled radio", async () => {
		render(RadioGroupFixture);
		screen.getByRole("radio", { name: "Card" }).focus();

		await userEvent.keyboard("{ArrowDown}");
		expect(document.activeElement).toBe(
			screen.getByRole("radio", { name: "M-Pesa" }),
		);
		expect(screen.getByTestId("value").textContent).toBe("mpesa");

		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement).toBe(
			screen.getByRole("radio", { name: "Card" }),
		);
		expect(screen.getByTestId("value").textContent).toBe("card");
	});

	it("ignores clicks on a disabled radio", async () => {
		render(RadioGroupFixture);

		await userEvent.click(screen.getByRole("radio", { name: "Bank" }));
		expect(screen.getByTestId("value").textContent).toBe("card");
	});

	it("selects a radio when its wrapping label text is clicked", async () => {
		render(FormLabelsFixture);

		await userEvent.click(screen.getByText("Yearly"));
		expect(screen.getByTestId("state").textContent).toBe("false,false,yearly");
		expect(screen.getAllByRole("radio")[1]?.getAttribute("aria-checked")).toBe(
			"true",
		);
	});

	it("selects from a <label for> and takes its name from that label", async () => {
		render(LabelForFixture);

		await userEvent.click(screen.getByText("Yearly"));
		expect(screen.getByTestId("state").textContent).toBe("false,false,yearly");
		expect(
			screen
				.getByRole("radio", { name: "Yearly" })
				.getAttribute("aria-checked"),
		).toBe("true");
	});
});
