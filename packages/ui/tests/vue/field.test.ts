import {
	Field as ReactField,
	FieldControl as ReactFieldControl,
	FieldDescription as ReactFieldDescription,
	FieldError as ReactFieldError,
	FieldLabel as ReactFieldLabel,
} from "@senly/ui/react/field";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "../../src/vue/field";
import { NumberField } from "../../src/vue/number-field";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Field", () => {
	it("matches the React DOM for a required, invalid field", async () => {
		const react = await renderReact(
			createElement(
				ReactField,
				{ required: true, invalid: true },
				createElement(ReactFieldLabel, null, "Email"),
				createElement(ReactFieldControl),
				createElement(ReactFieldDescription, null, "Work email"),
				createElement(ReactFieldError, { match: true }, "Enter an email."),
			),
		);
		const vue = await renderVue(() =>
			h(Field, { required: true, invalid: true }, () => [
				h(FieldLabel, null, () => "Email"),
				h(FieldControl),
				h(FieldDescription, null, () => "Work email"),
				h(FieldError, { match: true }, () => "Enter an email."),
			]),
		);
		const except = { "field-control": ["aria-invalid"] };
		expect(snapshot(vue, except)).toEqual(snapshot(react, except));
		const error = vue.querySelector('[data-slot="field-error"]');
		expect(error?.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
		expect(error?.querySelector("span")?.textContent).toBe("Enter an email.");
	});

	it("links the label to its control and hides errors until invalid", async () => {
		const vue = await renderVue(() =>
			h(Field, null, () => [
				h(FieldLabel, null, () => "Name"),
				h(FieldControl),
				h(FieldError, null, () => "Required"),
			]),
		);
		const label = vue.querySelector("label");
		const input = vue.querySelector("input");
		expect(label?.getAttribute("for")).toBe(input?.id);
		expect(vue.querySelector('[data-slot="field-error"]')).toBeNull();
		expect(vue.querySelector(".senly-field__required")).toBeNull();
	});

	it("marks nested controls required", async () => {
		const vue = await renderVue(() =>
			h(Field, { required: true }, () => [h(NumberField)]),
		);
		expect(
			vue
				.querySelector('[data-slot="number-field-input"]')
				?.getAttribute("aria-required"),
		).toBe("true");
	});
});
