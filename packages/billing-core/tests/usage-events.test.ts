import { describe, expect, it } from "vitest";

import {
	createUsageEventFormatters,
	defaultUsageEventsLabels,
	filterUsageEvents,
	groupUsageEventsByDay,
	previousDayKey,
	type UsageEvent,
	usageEventFilterOptions,
	usageEventQuantityLabel,
	usageEventsCountLabel,
	usageEventsNoMatchesLabel,
	usageEventTimeLabel,
} from "../src/usage-events";

const utc = createUsageEventFormatters("en-US", "UTC", undefined);
const labels = defaultUsageEventsLabels;

function event(
	id: string,
	timestamp: string,
	overrides: Partial<UsageEvent> = {},
): UsageEvent {
	return {
		id,
		meter: "sms",
		quantity: 1,
		timestamp,
		source: "api",
		...overrides,
	};
}

describe("previousDayKey", () => {
	it("steps back across month, leap-year and year boundaries", () => {
		expect(previousDayKey("2024-05-02")).toBe("2024-05-01");
		expect(previousDayKey("2024-03-01")).toBe("2024-02-29");
		expect(previousDayKey("2023-03-01")).toBe("2023-02-28");
		expect(previousDayKey("2024-01-01")).toBe("2023-12-31");
	});

	it("ignores daylight saving changes", () => {
		expect(previousDayKey("2024-03-11")).toBe("2024-03-10");
		expect(previousDayKey("2024-11-04")).toBe("2024-11-03");
	});
});

describe("createUsageEventFormatters", () => {
	it("builds a YYYY-MM-DD day key in the given zone", () => {
		const nairobi = createUsageEventFormatters(
			"en-US",
			"Africa/Nairobi",
			undefined,
		);
		const date = new Date("2024-05-01T22:30:00Z");
		expect(utc.dayKey.format(date)).toBe("2024-05-01");
		expect(nairobi.dayKey.format(date)).toBe("2024-05-02");
	});

	it("applies the number format", () => {
		const money = createUsageEventFormatters("en-US", "UTC", {
			minimumFractionDigits: 2,
		});
		expect(money.number.format(1234)).toBe("1,234.00");
	});
});

describe("filterUsageEvents", () => {
	const events = [
		event("evt_1", "2024-05-01T10:00:00Z", {
			meter: "sms",
			source: "Checkout",
		}),
		event("evt_2", "2024-05-01T10:00:00Z", {
			meter: "api",
			source: "Dashboard",
		}),
		event("evt_3", "2024-05-01T10:00:00Z", { meter: "sms", source: "Webhook" }),
	];
	const names = new Map([
		["sms", "SMS sent"],
		["api", "API calls"],
	]);
	const meterName = (id: string) => names.get(id) ?? id;

	it("returns everything unfiltered", () => {
		const result = filterUsageEvents(
			events,
			{ meter: null, query: "", searchable: true },
			meterName,
		);
		expect(result.visible).toHaveLength(3);
		expect(result.filtered).toBe(false);
	});

	it("filters by meter", () => {
		const result = filterUsageEvents(
			events,
			{ meter: "sms", query: "", searchable: false },
			meterName,
		);
		expect(result.visible.map((item) => item.id)).toEqual(["evt_1", "evt_3"]);
		expect(result.filtered).toBe(true);
	});

	it("searches meter name, source and id, trimmed and case-insensitive", () => {
		const search = (query: string) =>
			filterUsageEvents(
				events,
				{ meter: null, query, searchable: true },
				meterName,
			).visible.map((item) => item.id);
		expect(search("  API CALLS ")).toEqual(["evt_2"]);
		expect(search("webhook")).toEqual(["evt_3"]);
		expect(search("EVT_1")).toEqual(["evt_1"]);
		expect(search("nothing")).toEqual([]);
	});

	it("ignores the query when search is off", () => {
		const result = filterUsageEvents(
			events,
			{ meter: null, query: "webhook", searchable: false },
			meterName,
		);
		expect(result.visible).toHaveLength(3);
		expect(result.filtered).toBe(false);
	});

	it("does not count a blank query as a filter", () => {
		const result = filterUsageEvents(
			events,
			{ meter: null, query: "   ", searchable: true },
			meterName,
		);
		expect(result.filtered).toBe(false);
	});

	it("combines meter and search", () => {
		const result = filterUsageEvents(
			events,
			{ meter: "sms", query: "checkout", searchable: true },
			meterName,
		);
		expect(result.visible.map((item) => item.id)).toEqual(["evt_1"]);
	});
});

describe("groupUsageEventsByDay", () => {
	const reference = new Date("2024-05-03T12:00:00Z");

	it("labels today and yesterday and formats older days", () => {
		const groups = groupUsageEventsByDay(
			[
				event("a", "2024-05-03T09:00:00Z"),
				event("b", "2024-05-03T01:00:00Z"),
				event("c", "2024-05-02T23:00:00Z"),
				event("d", "2024-04-30T08:00:00Z"),
			],
			reference,
			true,
			utc,
			labels,
		);
		expect(
			groups.map((group) => [
				group.key,
				group.label,
				group.events.map((item) => item.id),
			]),
		).toEqual([
			["2024-05-03", "Today", ["a", "b"]],
			["2024-05-02", "Yesterday", ["c"]],
			["2024-04-30", "Tue, Apr 30", ["d"]],
		]);
	});

	it("starts a new group whenever the day changes between consecutive events", () => {
		const groups = groupUsageEventsByDay(
			[
				event("a", "2024-05-03T09:00:00Z"),
				event("b", "2024-05-02T09:00:00Z"),
				event("c", "2024-05-03T08:00:00Z"),
			],
			reference,
			true,
			utc,
			labels,
		);
		expect(groups.map((group) => group.key)).toEqual([
			"2024-05-03",
			"2024-05-02",
			"2024-05-03",
		]);
	});

	it("puts every event in one group when grouping is off", () => {
		const groups = groupUsageEventsByDay(
			[event("a", "2024-05-03T09:00:00Z"), event("b", "2024-04-01T09:00:00Z")],
			reference,
			false,
			utc,
			labels,
		);
		expect(groups).toHaveLength(1);
		expect(groups[0]?.key).toBe("all");
		expect(groups[0]?.events.map((item) => item.id)).toEqual(["a", "b"]);
	});

	it("uses the formatter's zone for today", () => {
		const nairobi = createUsageEventFormatters(
			"en-US",
			"Africa/Nairobi",
			undefined,
		);
		const groups = groupUsageEventsByDay(
			[event("a", "2024-05-02T22:00:00Z")],
			new Date("2024-05-02T23:00:00Z"),
			true,
			nairobi,
			labels,
		);
		expect(groups[0]?.key).toBe("2024-05-03");
		expect(groups[0]?.label).toBe("Today");
	});

	it("returns no groups for no events", () => {
		expect(groupUsageEventsByDay([], reference, true, utc, labels)).toEqual([]);
	});
});

describe("usageEventTimeLabel", () => {
	const reference = new Date("2024-05-03T12:00:00Z");
	const label = (timestamp: string, groupByDay = true, time?: string) =>
		usageEventTimeLabel(
			event("a", timestamp, { time }),
			reference,
			groupByDay,
			utc,
			labels,
		);

	it("prefers an explicit time", () => {
		expect(label("2024-05-03T11:59:59Z", true, "noon-ish")).toBe("noon-ish");
	});

	it("reads just now under a minute", () => {
		expect(label("2024-05-03T12:00:00Z")).toBe("Just now");
		expect(label("2024-05-03T11:59:00.001Z")).toBe("Just now");
	});

	it("reads relative minutes under an hour, rounding down", () => {
		expect(label("2024-05-03T11:59:00Z")).toBe(
			utc.relative.format(-1, "minute"),
		);
		expect(label("2024-05-03T11:54:01Z")).toBe(
			utc.relative.format(-5, "minute"),
		);
		expect(label("2024-05-03T11:00:00.001Z")).toBe(
			utc.relative.format(-59, "minute"),
		);
	});

	it("shows the clock from an hour on, or with date when not grouping", () => {
		expect(label("2024-05-03T11:00:00Z")).toBe("11:00 AM");
		expect(label("2024-05-03T11:00:00Z", false)).toBe("May 3, 11:00 AM");
	});

	it("shows the clock for future events", () => {
		expect(label("2024-05-03T12:00:30Z")).toBe("12:00 PM");
	});
});

describe("usageEventQuantityLabel", () => {
	it("uses the event unit before the meter unit", () => {
		expect(
			usageEventQuantityLabel(
				event("a", "2024-05-03T12:00:00Z", { quantity: 1200, unit: "credits" }),
				{ id: "sms", name: "SMS", unit: "messages" },
				utc.number,
			),
		).toBe("1,200 credits");
		expect(
			usageEventQuantityLabel(
				event("a", "2024-05-03T12:00:00Z", { quantity: 3 }),
				{ id: "sms", name: "SMS", unit: "messages" },
				utc.number,
			),
		).toBe("3 messages");
	});

	it("shows the bare number without a unit", () => {
		expect(
			usageEventQuantityLabel(
				event("a", "2024-05-03T12:00:00Z", { quantity: 3 }),
				undefined,
				utc.number,
			),
		).toBe("3");
		expect(
			usageEventQuantityLabel(
				event("a", "2024-05-03T12:00:00Z", { quantity: 3, unit: "" }),
				{ id: "sms", name: "SMS", unit: "messages" },
				utc.number,
			),
		).toBe("3");
	});
});

describe("usageEventsCountLabel", () => {
	it("picks the plural form and formats the count", () => {
		expect(usageEventsCountLabel(1, utc, labels)).toBe("1 event shown");
		expect(usageEventsCountLabel(0, utc, labels)).toBe("0 events shown");
		expect(usageEventsCountLabel(1234, utc, labels)).toBe("1,234 events shown");
	});
});

describe("usageEventsNoMatchesLabel", () => {
	const meterName = (id: string) => (id === "sms" ? "SMS" : id);

	it("names the search, the meter, or both", () => {
		expect(
			usageEventsNoMatchesLabel(
				{ meter: null, query: " nightly ", searchable: true },
				meterName,
				labels,
			),
		).toBe("No events match “nightly”");
		expect(
			usageEventsNoMatchesLabel(
				{ meter: "sms", query: "", searchable: true },
				meterName,
				labels,
			),
		).toBe("No events for SMS");
		expect(
			usageEventsNoMatchesLabel(
				{ meter: "sms", query: "nightly", searchable: true },
				meterName,
				labels,
			),
		).toBe("No events for SMS match “nightly”");
	});

	it("ignores the query when search is off", () => {
		expect(
			usageEventsNoMatchesLabel(
				{ meter: "sms", query: "nightly", searchable: false },
				meterName,
				labels,
			),
		).toBe("No events for SMS");
	});
});

describe("usageEventFilterOptions", () => {
	it("leads with the all option", () => {
		expect(
			usageEventFilterOptions(
				[
					{ id: "sms", name: "SMS" },
					{ id: "api", name: "API" },
				],
				"All",
			),
		).toEqual([
			{ id: null, label: "All" },
			{ id: "sms", label: "SMS" },
			{ id: "api", label: "API" },
		]);
	});
});
