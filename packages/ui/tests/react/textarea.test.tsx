import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Textarea } from "../../src/textarea";

describe("Textarea", () => {
	it("renders a textarea and exposes its design-system slot", () => {
		const markup = renderToStaticMarkup(
			<Textarea className="consumer-class" placeholder="Notes" rows={4} />,
		);

		expect(markup).toContain('data-slot="textarea"');
		expect(markup).toContain("senly-textarea");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain('placeholder="Notes"');
		expect(markup).toContain('rows="4"');
	});
});
