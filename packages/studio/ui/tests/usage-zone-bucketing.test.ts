import { describe, expect, it } from "vitest";

import type { UsageEventSummary } from "../../src/lanes/domain/contract";
import {
	dailyUsage,
	dayIn,
	usageWindow,
	zonedDayEnd,
	zonedDayStart,
} from "../src/routes/meters/usage-series";

const LONDON = "Europe/London";
const NEW_YORK = "America/New_York";

let serial = 0;
const event = (timestamp: string): UsageEventSummary => {
	serial += 1;
	return {
		id: `uev_00000000-0000-4000-8000-${serial.toString().padStart(12, "0")}`,
		customerId: null,
		customerName: null,
		externalCustomerId: "crm_1",
		eventName: "calls",
		properties: {},
		timestamp,
		createdAt: timestamp,
	};
};

describe("usage days across the 28 Mar 2027 clock change in London", () => {
	it("starts 28 Mar at 00:00 UTC and 29 Mar at 23:00 UTC on 28 Mar", () => {
		expect(new Date(zonedDayStart("2027-03-28", LONDON)).toISOString()).toBe(
			"2027-03-28T00:00:00.000Z",
		);
		expect(new Date(zonedDayStart("2027-03-29", LONDON)).toISOString()).toBe(
			"2027-03-28T23:00:00.000Z",
		);
		expect(new Date(zonedDayEnd("2027-03-28", LONDON)).toISOString()).toBe(
			"2027-03-28T22:59:59.999Z",
		);
	});

	it("puts 23:30 UTC on 28 Mar into 29 Mar", () => {
		expect(dayIn(Date.parse("2027-03-28T22:59:59Z"), LONDON)).toBe(
			"2027-03-28",
		);
		expect(dayIn(Date.parse("2027-03-28T23:00:00Z"), LONDON)).toBe(
			"2027-03-29",
		);
	});

	it("counts each event once in the 23-hour day and the days around it", () => {
		const days = dailyUsage(
			[
				event("2027-03-27T23:30:00Z"),
				event("2027-03-28T00:30:00Z"),
				event("2027-03-28T22:30:00Z"),
				event("2027-03-28T23:30:00Z"),
			],
			{ aggregation: "COUNT", aggregationProperty: null },
			"2027-03-27",
			"2027-03-29",
			LONDON,
		);

		expect(days).toEqual([
			{ day: "2027-03-27", value: 1, events: 1 },
			{ day: "2027-03-28", value: 2, events: 2 },
			{ day: "2027-03-29", value: 1, events: 1 },
		]);
	});

	it("buckets the same events by UTC day differently", () => {
		const days = dailyUsage(
			[event("2027-03-28T23:30:00Z")],
			{ aggregation: "COUNT", aggregationProperty: null },
			"2027-03-28",
			"2027-03-29",
			"UTC",
		);

		expect(days.map((day) => day.events)).toEqual([1, 0]);
	});

	it("ends the window on the newest event's local day", () => {
		expect(
			usageWindow(
				"2027-03-28T23:30:00Z",
				new Date("2027-04-10T00:00:00Z"),
				LONDON,
				3,
			),
		).toEqual({ from: "2027-03-27", to: "2027-03-29" });
	});
});

describe("usage days in New York on 14 Mar 2027", () => {
	it("makes 14 Mar 23 hours long", () => {
		const hours =
			(zonedDayStart("2027-03-15", NEW_YORK) -
				zonedDayStart("2027-03-14", NEW_YORK)) /
			3_600_000;

		expect(hours).toBe(23);
		expect(new Date(zonedDayStart("2027-03-14", NEW_YORK)).toISOString()).toBe(
			"2027-03-14T05:00:00.000Z",
		);
	});
});
