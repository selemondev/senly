import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RadioGroup, RadioGroupItem } from "../../src/radio-group";

describe("RadioGroup", () => {
	it("renders an accessible group of radios with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<RadioGroup defaultValue="a" className="consumer-class">
				<RadioGroupItem value="a" />
				<RadioGroupItem value="b" />
			</RadioGroup>,
		);

		expect(markup).toContain('role="radiogroup"');
		expect(markup).toContain('data-slot="radio-group"');
		expect(markup).toContain('data-slot="radio-group-item"');
		expect(markup).toContain('role="radio"');
		expect(markup).toContain("consumer-class");
	});
});
