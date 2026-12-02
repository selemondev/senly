import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DatePicker } from "../../src/date-picker";

describe("DatePicker", () => {
	it("shows the placeholder until a date is chosen", () => {
		const markup = renderToStaticMarkup(<DatePicker placeholder="When?" />);

		expect(markup).toContain('data-slot="date-picker"');
		expect(markup).toContain("data-placeholder");
		expect(markup).toContain("When?");
	});

	it("formats the selected date in the trigger", () => {
		const markup = renderToStaticMarkup(
			<DatePicker value={new Date(2026, 8, 7)} locale="en-US" />,
		);

		expect(markup).toContain("Sep 7, 2026");
		expect(markup).not.toContain("data-placeholder");
	});
});
