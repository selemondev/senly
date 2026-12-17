import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChartTooltipContent } from "../../src/chart";

describe("Chart", () => {
	it("renders tooltip content for active payloads", () => {
		const markup = renderToStaticMarkup(
			<ChartTooltipContent
				active
				label="Jan"
				payload={[{ name: "Revenue", value: 42, color: "#ff5800" }]}
				className="consumer-class"
			/>,
		);

		expect(markup).toContain("senly-chart__tooltip");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Revenue");
		expect(markup).toContain("42");
	});

	it("renders nothing when inactive", () => {
		const markup = renderToStaticMarkup(<ChartTooltipContent active={false} />);
		expect(markup).toBe("");
	});
});
