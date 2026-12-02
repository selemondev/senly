import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Input } from "../../src/input";

describe("Input", () => {
	it("defaults to a text input and exposes its design-system slot", () => {
		const markup = renderToStaticMarkup(<Input className="consumer-class" />);

		expect(markup).toContain('type="text"');
		expect(markup).toContain('data-slot="input"');
		expect(markup).toContain("senly-input");
		expect(markup).toContain("consumer-class");
	});

	it("forwards native attributes and honors an explicit type", () => {
		const markup = renderToStaticMarkup(
			<Input type="email" placeholder="you@example.com" disabled />,
		);

		expect(markup).toContain('type="email"');
		expect(markup).toContain('placeholder="you@example.com"');
		expect(markup).toContain('disabled=""');
	});
});
