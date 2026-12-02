import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { NumberField } from "../../src/number-field";

describe("NumberField", () => {
	it("renders a stepper input with its slots", () => {
		const markup = renderToStaticMarkup(
			<NumberField defaultValue={5} className="consumer-class" />,
		);

		expect(markup).toContain('data-slot="number-field"');
		expect(markup).toContain('data-slot="number-field-input"');
		expect(markup).toContain("senly-number-field__button");
		expect(markup).toContain("consumer-class");
	});
});
