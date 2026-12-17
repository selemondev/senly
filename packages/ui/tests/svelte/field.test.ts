import {
	Field as ReactField,
	FieldControl as ReactFieldControl,
	FieldDescription as ReactFieldDescription,
	FieldError as ReactFieldError,
	FieldLabel as ReactFieldLabel,
} from "@senly/ui/react/field";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import FieldFixture from "./fixtures/field-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

function reactField(props: {
	required?: boolean;
	invalid?: boolean;
	disabled?: boolean;
	match?: boolean;
	description?: boolean;
}) {
	return h(
		ReactField,
		{
			required: props.required,
			invalid: props.invalid,
			disabled: props.disabled,
			name: "email",
		},
		h(ReactFieldLabel, null, "Email"),
		h(ReactFieldControl, { placeholder: "you@example.com" }),
		props.description === false
			? null
			: h(ReactFieldDescription, null, "We never share it."),
		h(ReactFieldError, { match: props.match }, "Enter an email address."),
	);
}

afterEach(unmountReact);

describe("Field", () => {
	it.each([
		["required with a forced error", { required: true, match: true }],
		[
			"invalid and disabled",
			{ invalid: true, disabled: true, description: false },
		],
		["invalid", { invalid: true }],
		["valid", {}],
	] as const)("matches the React DOM contract, %s", async (_, props) => {
		const react = await renderReact(reactField(props));
		const { container } = render(FieldFixture, props);
		await tick();

		const except = { "field-label": ["for"] };
		expect(snapshot(container, except)).toEqual(snapshot(react, except));
		expect(
			container
				.querySelector(".senly-field__error")
				?.innerHTML.replace(/<!--.*?-->/g, ""),
		).toBe(react.querySelector(".senly-field__error")?.innerHTML);
	});

	it("links the label, description and error to the control", async () => {
		render(FieldFixture, { match: true });
		await tick();
		const control = screen.getByRole("textbox", { name: "Email" });
		const description = screen.getByText("We never share it.");
		const error = screen.getByText("Enter an email address.").parentElement;

		expect(control.getAttribute("aria-describedby")).toBe(
			`${description.id} ${error?.id}`,
		);
		expect(control.getAttribute("name")).toBe("email");

		await userEvent.click(screen.getByText("Email"));
		expect(document.activeElement).toBe(control);
	});

	it("shows the native validation message while the control is invalid", async () => {
		render(FieldFixture, { controlRequired: true });
		await tick();
		const control = screen.getByRole<HTMLInputElement>("textbox", {
			name: "Email",
		});

		expect(document.querySelector("[data-slot=field-error]")).toBeNull();
		control.checkValidity();
		await tick();
		const error = document.querySelector("[data-slot=field-error]");
		expect(error?.textContent).toBe(control.validationMessage);
		expect(control.getAttribute("aria-invalid")).toBe("true");
		expect(control.hasAttribute("data-invalid")).toBe(true);

		await userEvent.type(control, "a@b.co");
		expect(document.querySelector("[data-slot=field-error]")).toBeNull();
		expect(control.hasAttribute("aria-invalid")).toBe(false);
	});
});
