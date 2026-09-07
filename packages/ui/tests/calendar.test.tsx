import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Calendar } from "../src/calendar";

describe("Calendar", () => {
	it("renders a month grid with the design-system class", () => {
		const markup = renderToStaticMarkup(
			<Calendar mode="single" className="consumer-class" />,
		);

		expect(markup).toContain("senly-calendar");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("rdp-");
	});
});
