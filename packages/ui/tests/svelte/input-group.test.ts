import {
	InputGroup as ReactInputGroup,
	InputGroupAddon as ReactInputGroupAddon,
	InputGroupButton as ReactInputGroupButton,
	InputGroupInput as ReactInputGroupInput,
	InputGroupText as ReactInputGroupText,
	InputGroupTextarea as ReactInputGroupTextarea,
} from "@senly/ui/react/input-group";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import InputGroupFixture from "./fixtures/input-group-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("InputGroup", () => {
	it.each([false, true])(
		"matches the React DOM contract, textarea %s",
		async (textarea) => {
			const react = await renderReact(
				h(
					ReactInputGroup,
					null,
					h(ReactInputGroupAddon, null, h(ReactInputGroupText, null, "$")),
					textarea
						? h(ReactInputGroupTextarea, { "aria-label": "Message" })
						: h(ReactInputGroupInput, {
								"aria-label": "Amount",
								placeholder: "0.00",
							}),
					h(
						ReactInputGroupAddon,
						{ align: "block-end" },
						h(ReactInputGroupButton, null, "Go"),
					),
				),
			);
			const { container } = render(InputGroupFixture, { textarea });

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);

	it("moves a click on the addon into the group's control", async () => {
		render(InputGroupFixture);

		await userEvent.click(screen.getByText("$"));
		expect(document.activeElement).toBe(
			screen.getByRole("textbox", { name: "Amount" }),
		);
	});

	it("leaves focus with a button inside the addon", async () => {
		render(InputGroupFixture);
		const button = screen.getByRole("button", { name: "Go" });

		await userEvent.click(button);
		expect(document.activeElement).toBe(button);
	});

	it("lets the consumer's click handler opt out of moving focus", async () => {
		const onAddonClick = vi.fn((event: MouseEvent) => event.preventDefault());
		render(InputGroupFixture, { onAddonClick });

		await userEvent.click(screen.getByText("$"));
		expect(onAddonClick).toHaveBeenCalledOnce();
		expect(document.activeElement).not.toBe(
			screen.getByRole("textbox", { name: "Amount" }),
		);
	});
});
