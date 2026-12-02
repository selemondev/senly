import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Popover, PopoverContent, PopoverTrigger } from "../../src/popover";

describe("Popover", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Popover>
				<PopoverTrigger className="consumer-class">Open</PopoverTrigger>
				<PopoverContent>Popover body</PopoverContent>
			</Popover>,
		);

		expect(markup).toContain('data-slot="popover-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Open");
	});
});
