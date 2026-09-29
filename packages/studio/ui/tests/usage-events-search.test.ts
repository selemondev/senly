import { describe, expect, it } from "vitest";

import { usageEventListQuerySchema } from "../../src/lanes/domain/contract";
import {
	dateFilterDay,
	initialUsageEventsSearch,
	usageEventQueryFromSearch,
	usageEventsSearchSchema,
} from "../src/routes/usage-events/search";

const EVENT = "uev_40130000-0000-4000-8000-000000000001";
const OLDER = "uev_40130000-0000-4000-8000-000000000002";
const METER = "mtr_400d0000-0000-4000-8000-000000c65d40";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

describe("usageEventsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			usageEventsSearchSchema.parse({
				limit: "0",
				customer: "amina",
				event_name: "x".repeat(256),
				from: "2026-02-30",
				to: "yesterday",
				starting_after: METER,
				page: "1",
			}),
		).toEqual(initialUsageEventsSearch);
	});

	it("keeps the page and filters a shared link carries", () => {
		expect(
			usageEventsSearchSchema.parse({
				limit: "100",
				ending_before: EVENT,
				page: "3",
				customer: CUSTOMER,
				event_name: "api.call",
				from: "2026-09-01",
				to: "2026-09-30",
			}),
		).toEqual({
			limit: 100,
			ending_before: EVENT,
			page: 3,
			customer: CUSTOMER,
			event_name: "api.call",
			from: "2026-09-01",
			to: "2026-09-30",
		});
	});

	it("keeps only the older-page cursor when a url carries both", () => {
		expect(
			usageEventsSearchSchema.parse({
				starting_after: EVENT,
				ending_before: OLDER,
			}),
		).toEqual({ limit: 25, starting_after: EVENT });
	});

	it("drops an end day before the start day rather than send a window the lane refuses", () => {
		expect(
			usageEventsSearchSchema.parse({ from: "2026-09-30", to: "2026-09-01" }),
		).toEqual({ limit: 25, from: "2026-09-30" });
		expect(
			usageEventsSearchSchema.parse({ from: "2026-09-30", to: "2026-09-30" }),
		).toEqual({ limit: 25, from: "2026-09-30", to: "2026-09-30" });
	});
});

describe("usageEventQueryFromSearch", () => {
	it("sends whole UTC days, both included", () => {
		const query = usageEventQueryFromSearch({
			...initialUsageEventsSearch,
			customer: CUSTOMER,
			event_name: "api.call",
			from: "2026-09-01",
			to: "2026-09-30",
		});
		expect(query).toEqual({
			limit: 25,
			customer: CUSTOMER,
			eventName: "api.call",
			from: "2026-09-01T00:00:00.000Z",
			to: "2026-09-30T23:59:59.999Z",
		});
		expect(usageEventListQuerySchema.safeParse(query).success).toBe(true);
	});
});

describe("dateFilterDay", () => {
	it("holds a year still being typed, which the date box reports as 0002 then 0020", () => {
		expect(
			["0002-12-20", "0020-12-20", "0202-12-20"].map(dateFilterDay),
		).toEqual([null, null, null]);
		expect(dateFilterDay("2025-12-20")).toBe("2025-12-20");
	});

	it("clears the bound on an empty box and holds a day the calendar lacks", () => {
		expect(dateFilterDay("")).toBeUndefined();
		expect(dateFilterDay("2026-02-30")).toBeNull();
	});
});
