import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DateRangePicker } from "../src/date-range-picker";

const minDate = new Date(2026, 8, 4);

describe("DateRangePicker", () => {
	it("prompts for dates when nothing is selected", () => {
		const markup = renderToStaticMarkup(<DateRangePicker minDate={minDate} />);

		expect(markup).toContain("Add dates");
		expect(markup).toContain("Start");
		expect(markup).toContain("End");
		expect(markup).toContain("September");
		expect(markup).toContain("2026");
	});

	it("asks for the end date once the start is chosen", () => {
		const markup = renderToStaticMarkup(
			<DateRangePicker
				minDate={minDate}
				endLabel="Return"
				value={{ from: new Date(2026, 8, 9) }}
			/>,
		);

		expect(markup).toContain("Pick return date");
		expect(markup).toContain("Sep 9");
	});

	it("counts days between start and end", () => {
		const markup = renderToStaticMarkup(
			<DateRangePicker
				minDate={minDate}
				value={{ from: new Date(2026, 8, 10), to: new Date(2026, 8, 17) }}
			/>,
		);

		expect(markup).toContain("7 days");
		expect(markup).toContain("Sep 10");
		expect(markup).toContain("Sep 17");
		expect(markup).toContain("rdp-range_start");
		expect(markup).toContain("rdp-range_middle");
		expect(markup).toContain("rdp-range_end");
	});

	it("disables days before minDate", () => {
		const markup = renderToStaticMarkup(<DateRangePicker minDate={minDate} />);
		const disabledDays = [
			...markup.matchAll(/rdp-disabled[^>]*data-day="([^"]+)"/g),
		]
			.map((m) => m[1])
			.filter((day) => day.startsWith("2026-09"));

		expect(disabledDays).toEqual(["2026-09-01", "2026-09-02", "2026-09-03"]);
	});
});
