import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Field,
	FieldControl,
	FieldDescription,
	FieldLabel,
} from "../src/field";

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
