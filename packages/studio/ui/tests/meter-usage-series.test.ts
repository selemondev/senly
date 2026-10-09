import { describe, expect, it } from "vitest";

import type { UsageEventSummary } from "../../src/lanes/domain/contract";
import {
	busiestDay,
	dailyUsage,
	figureLabel,
	periodDays,
	usageFigure,
	usageWindow,
} from "../src/routes/meters/usage-series";

let serial = 0;
const event = (
	customer: string,
	timestamp: string,
	properties: UsageEventSummary["properties"] = {},
): UsageEventSummary => {
	serial += 1;
	return {
		id: `uev_00000000-0000-4000-8000-${serial.toString().padStart(12, "0")}`,
		customerId: null,
		customerName: null,
		externalCustomerId: customer,
		eventName: "storage.usage",
		properties,
		timestamp,
		createdAt: timestamp,
	};
};

describe("usageWindow", () => {
	it("ends on the newest event's UTC day, so an idle meter still opens on its usage", () => {
		// 23:30 at UTC−7 on 4 January is already 5 January in UTC.
		expect(
			usageWindow(
				"2026-01-04T23:30:00-07:00",
				new Date("2026-10-09T12:00:00Z"),
			),
		).toEqual({ from: "2025-12-07", to: "2026-01-05" });
	});
	it("ends today when the meter has no events", () => {
		expect(usageWindow(null, new Date("2028-03-01T08:00:00Z"), 7)).toEqual({
			from: "2028-02-24",
			to: "2028-03-01",
		});
	});
	it("counts both ends of a period", () => {
		expect(periodDays("2026-01-01", "2026-01-30")).toBe(30);
		expect(periodDays("2026-01-02", "2026-01-01")).toBe(0);
	});
});

describe("usageFigure", () => {
	const events = [
		event("crm_1", "2026-01-01T08:00:00Z", { gb: 4 }),
		event("crm_1", "2026-01-01T20:00:00Z", { gb: 3 }),
		event("crm_2", "2026-01-01T12:00:00Z", { gb: "10" }),
		event("crm_2", "2026-01-02T12:00:00Z", { gb: "oops" }),
	];

	it("bills each customer on their own, then adds the customers up", () => {
		const meter = (aggregation: string) => ({
			aggregation,
			aggregationProperty: "gb",
		});
		expect(usageFigure(events, meter("COUNT"))).toBe(4);
		expect(usageFigure(events, meter("SUM"))).toBe(17);
		// The largest of crm_1 (4) and of crm_2 (10).
		expect(usageFigure(events, meter("MAX"))).toBe(14);
		// crm_1's newest is 3; crm_2's newest reading is not a number, so its last good one stands.
		expect(usageFigure(events, meter("LAST_DURING_PERIOD"))).toBe(13);
	});

	it("draws every day in the window, empty days as zero", () => {
		const days = dailyUsage(
			events,
			{ aggregation: "SUM", aggregationProperty: "gb" },
			"2025-12-31",
			"2026-01-02",
		);
		expect(days).toEqual([
			{ day: "2025-12-31", value: 0, events: 0 },
			{ day: "2026-01-01", value: 17, events: 3 },
			{ day: "2026-01-02", value: 0, events: 1 },
		]);
		expect(busiestDay(days)?.day).toBe("2026-01-01");
		expect(busiestDay(days.map((day) => ({ ...day, value: 0 })))).toBeNull();
	});

	it("names the figure after the aggregation and its property", () => {
		expect(
			figureLabel({ aggregation: "COUNT", aggregationProperty: null }),
		).toBe("Events");
		expect(
			figureLabel({ aggregation: "SUM", aggregationProperty: "tokens" }),
		).toBe("Total tokens");
		expect(figureLabel({ aggregation: "MAX", aggregationProperty: "gb" })).toBe(
			"Peak gb",
		);
		expect(
			figureLabel({
				aggregation: "LAST_DURING_PERIOD",
				aggregationProperty: "terminals",
			}),
		).toBe("Latest terminals");
	});
});
