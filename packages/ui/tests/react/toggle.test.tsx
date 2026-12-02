import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Toggle } from "../../src/toggle";

describe("Toggle", () => {
	it("renders a two-state button with its slot and variant", () => {
		const markup = renderToStaticMarkup(
			<Toggle variant="outline" defaultPressed className="consumer-class">
				B
			</Toggle>,
		);

		expect(markup).toContain('data-slot="toggle"');
		expect(markup).toContain("senly-toggle--outline");
		expect(markup).toContain('aria-pressed="true"');
		expect(markup).toContain("consumer-class");
	});
});
