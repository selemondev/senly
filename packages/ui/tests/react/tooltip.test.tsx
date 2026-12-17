import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/tooltip";

describe("Tooltip", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Tooltip>
				<TooltipTrigger className="consumer-class">Hover me</TooltipTrigger>
				<TooltipContent>Tooltip text</TooltipContent>
			</Tooltip>,
		);

		expect(markup).toContain('data-slot="tooltip-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Hover me");
	});
});
