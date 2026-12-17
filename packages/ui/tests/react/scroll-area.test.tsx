import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ScrollArea } from "../../src/scroll-area";

describe("ScrollArea", () => {
	it("renders a viewport wrapping its content", () => {
		const markup = renderToStaticMarkup(
			<ScrollArea className="consumer-class" style={{ height: 120 }}>
				<div>Scrollable content</div>
			</ScrollArea>,
		);

		expect(markup).toContain('data-slot="scroll-area"');
		expect(markup).toContain('data-slot="scroll-area-viewport"');
		expect(markup).toContain("senly-scroll-area");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Scrollable content");
	});
});
