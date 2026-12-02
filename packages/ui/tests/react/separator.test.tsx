import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Separator } from "../../src/separator";

describe("Separator", () => {
	it("renders a horizontal separator by default", () => {
		const markup = renderToStaticMarkup(
			<Separator className="consumer-class" />,
		);

		expect(markup).toContain('data-slot="separator"');
		expect(markup).toContain('data-orientation="horizontal"');
		expect(markup).toContain('role="separator"');
		expect(markup).toContain("senly-separator");
		expect(markup).toContain("consumer-class");
	});

	it("supports a vertical orientation", () => {
		const markup = renderToStaticMarkup(<Separator orientation="vertical" />);

		expect(markup).toContain('data-orientation="vertical"');
	});
});
