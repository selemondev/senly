import { Switch as ReactSwitch } from "@senly/ui/react/switch";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Switch from "../../src/svelte/components/switch.svelte";
import FormLabelsFixture from "./fixtures/form-labels-fixture.svelte";
import LabelForFixture from "./fixtures/label-for-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("Switch", () => {
	it.each([
		["checked", { defaultChecked: true }, { checked: true }],
		["unchecked disabled", { disabled: true }, { disabled: true }],
	] as const)(
		"matches the React DOM contract, %s",
		async (_, reactProps, props) => {
			const react = await renderReact(
				h(ReactSwitch, { "aria-label": "Alerts", ...reactProps }),
			);
			const { container } = render(Switch, {
				"aria-label": "Alerts",
				...props,
			});

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);

	it("toggles with Space and Enter from the keyboard", async () => {
		const onCheckedChange = vi.fn();
		render(Switch, { "aria-label": "Alerts", onCheckedChange });
		const control = screen.getByRole("switch", { name: "Alerts" });

		control.focus();
		await userEvent.keyboard(" ");
		expect(onCheckedChange).toHaveBeenLastCalledWith(true);
		expect(control.hasAttribute("data-checked")).toBe(true);

		await userEvent.keyboard("{Enter}");
		expect(onCheckedChange).toHaveBeenLastCalledWith(false);
		expect(control.hasAttribute("data-unchecked")).toBe(true);
	});

	it("toggles once when the wrapping label text is clicked and submits with the form", async () => {
		render(FormLabelsFixture);

		await userEvent.click(screen.getByText("Alerts"));
		expect(screen.getByTestId("state").textContent).toBe("true,false,monthly");
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
			"true",
		);
		expect(
			new FormData(screen.getByTestId<HTMLFormElement>("form")).get("alerts"),
		).toBe("on");

		await userEvent.click(screen.getByRole("switch"));
		expect(screen.getByTestId("state").textContent).toBe("false,false,monthly");
	});

	it("toggles once from a <label for> and takes its name from that label", async () => {
		render(LabelForFixture);
		const control = screen.getByRole("switch", { name: "Alerts" });

		await userEvent.click(screen.getByText("Alerts"));
		expect(screen.getByTestId("state").textContent).toBe("true,false,monthly");
		expect(control.getAttribute("aria-checked")).toBe("true");
		expect(control.id).not.toBe("alerts");
	});
});
