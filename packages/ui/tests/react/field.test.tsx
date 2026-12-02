import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "../../src/field";

describe("Field", () => {
	it("composes label, control, and description with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Field className="consumer-class">
				<FieldLabel>Email</FieldLabel>
				<FieldControl placeholder="you@example.com" />
				<FieldDescription>We never share it.</FieldDescription>
			</Field>,
		);

		expect(markup).toContain('data-slot="field"');
		expect(markup).toContain('data-slot="field-label"');
		expect(markup).toContain('data-slot="field-control"');
		expect(markup).toContain("senly-input");
		expect(markup).toContain("consumer-class");
	});
});

describe("FieldError", () => {
	it("shows an error icon hidden from screen readers beside the message", () => {
		const markup = renderToStaticMarkup(
			<Field invalid>
				<FieldControl />
				<FieldError match>Enter an email address.</FieldError>
			</Field>,
		);
		const error = markup.slice(markup.indexOf('data-slot="field-error"'));
		const icon = error.slice(
			error.indexOf("<svg"),
			error.indexOf(">", error.indexOf("<svg")),
		);

		expect(icon).toContain('class="senly-field__error-icon"');
		expect(icon).toContain('aria-hidden="true"');
		expect(error).toContain("<span>Enter an email address.</span>");
	});
});
