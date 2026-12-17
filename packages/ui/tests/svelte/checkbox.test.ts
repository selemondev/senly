import { Checkbox as ReactCheckbox } from "@senly/ui/react/checkbox";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Checkbox from "../../src/svelte/components/checkbox.svelte";
import FormLabelsFixture from "./fixtures/form-labels-fixture.svelte";
import LabelForFixture from "./fixtures/label-for-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

const except = { checkbox: ["type"] };

describe("Checkbox", () => {
	it.each([
		["checked", { defaultChecked: true }, { checked: true }],
		["unchecked disabled", { disabled: true }, { disabled: true }],
		["indeterminate", { indeterminate: true }, { indeterminate: true }],
		["required", { required: true }, { required: true }],
	] as const)(
		"matches the React DOM contract, %s",
		async (_, reactProps, props) => {
			const react = await renderReact(
				h(ReactCheckbox, { "aria-label": "Terms", ...reactProps }),
			);
			const { container } = render(Checkbox, {
				"aria-label": "Terms",
				...props,
			});

			expect(snapshot(container, except)).toEqual(snapshot(react, except));
		},
	);

	it("toggles on click and Space, showing the indicator only when checked", async () => {
		const onCheckedChange = vi.fn();
		render(Checkbox, { "aria-label": "Terms", onCheckedChange });
		const box = screen.getByRole("checkbox", { name: "Terms" });

		expect(box.querySelector(".senly-checkbox__indicator")).toBeNull();
		await userEvent.click(box);
		expect(onCheckedChange).toHaveBeenLastCalledWith(true);
		expect(box.getAttribute("aria-checked")).toBe("true");
		expect(box.hasAttribute("data-checked")).toBe(true);
		expect(box.querySelector(".senly-checkbox__indicator")).not.toBeNull();

		box.focus();
		await userEvent.keyboard(" ");
		expect(onCheckedChange).toHaveBeenLastCalledWith(false);
		expect(box.hasAttribute("data-unchecked")).toBe(true);
	});

	it("checks an indeterminate box on click", async () => {
		render(Checkbox, { "aria-label": "All", indeterminate: true });
		const box = screen.getByRole("checkbox", { name: "All" });

		expect(box.getAttribute("aria-checked")).toBe("mixed");
		await userEvent.click(box);
		expect(box.getAttribute("aria-checked")).toBe("true");
		expect(box.hasAttribute("data-indeterminate")).toBe(false);
	});

	it("ignores clicks when disabled and leaves the tab order", async () => {
		render(Checkbox, { "aria-label": "Terms", disabled: true });
		const box = screen.getByRole("checkbox", { name: "Terms" });

		expect(box.getAttribute("tabindex")).toBe("-1");
		await userEvent.click(box);
		expect(box.getAttribute("aria-checked")).toBe("false");
	});

	it("toggles once when the wrapping label text is clicked and submits with the form", async () => {
		render(FormLabelsFixture);

		await userEvent.click(screen.getByText("Terms"));
		expect(screen.getByTestId("state").textContent).toBe("false,true,monthly");
		expect(
			new FormData(screen.getByTestId<HTMLFormElement>("form")).get("terms"),
		).toBe("yes");

		await userEvent.click(screen.getByRole("checkbox"));
		expect(screen.getByTestId("state").textContent).toBe("false,false,monthly");
	});

	it("toggles once from a <label for> and takes its name from that label", async () => {
		render(LabelForFixture);
		const box = screen.getByRole("checkbox", { name: "Terms" });

		await userEvent.click(screen.getByText("Terms"));
		expect(screen.getByTestId("state").textContent).toBe("false,true,monthly");
		expect(box.getAttribute("aria-checked")).toBe("true");
	});
});
