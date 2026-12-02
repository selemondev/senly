import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Label } from "../../src/label";

describe("Label", () => {
	it("renders a label bound to a control and exposes its slot", () => {
		const markup = renderToStaticMarkup(
			<Label htmlFor="email" className="consumer-class">
				Email
			</Label>,
		);

		expect(markup).toContain('data-slot="label"');
		expect(markup).toContain('for="email"');
		expect(markup).toContain("senly-label");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Email");
	});
});
