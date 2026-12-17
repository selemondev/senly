import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Calendar } from "../../src/calendar";

describe("Calendar", () => {
	it("renders a month grid with the design-system class", () => {
		const markup = renderToStaticMarkup(
			<Calendar mode="single" className="consumer-class" />,
		);

		expect(markup).toContain("senly-calendar");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("rdp-");
	});

	it("splits the caption into month and year and uses two-letter weekdays", () => {
		const markup = renderToStaticMarkup(
			<Calendar mode="single" defaultMonth={new Date(2026, 8, 1)} />,
		);

		expect(markup).toContain(
			'class="senly-calendar__caption-month">September<',
		);
		expect(markup).toContain('class="senly-calendar__caption-year">2026<');
		expect(markup).toMatch(/aria-label="Sunday"[^>]*>Su</);
		expect(markup).toMatch(/aria-label="Wednesday"[^>]*>We</);
	});
});
