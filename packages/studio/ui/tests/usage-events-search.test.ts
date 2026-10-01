import { describe, expect, it } from "vitest";

import { usageEventListQuerySchema } from "../../src/lanes/domain/contract";
import {
	dateDraftVerdict,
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
		).toEqual({ limit: 50, starting_after: EVENT });
	});

	it("drops an end day before the start day rather than send a window the lane refuses", () => {
		expect(
			usageEventsSearchSchema.parse({ from: "2026-09-30", to: "2026-09-01" }),
		).toEqual({ limit: 50, from: "2026-09-30" });
		expect(
			usageEventsSearchSchema.parse({ from: "2026-09-30", to: "2026-09-30" }),
		).toEqual({ limit: 50, from: "2026-09-30", to: "2026-09-30" });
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
			limit: 50,
			customer: CUSTOMER,
			eventName: "api.call",
			from: "2026-09-01T00:00:00.000Z",
			to: "2026-09-30T23:59:59.999Z",
		});
		expect(usageEventListQuerySchema.safeParse(query).success).toBe(true);
	});
});

describe("dateDraftVerdict", () => {
	const TO_ORDER = "Choose a To date on or after the From date";

	it("holds a year still being typed, which the date box reports as 0002 then 0020", () => {
		for (const typed of ["0002-12-20", "0020-12-20", "0202-12-20"]) {
			expect(dateDraftVerdict({ from: typed, to: "" }, {})).toEqual({
				send: null,
			});
		}
		expect(dateDraftVerdict({ from: "2025-12-20", to: "" }, {})).toEqual({
			send: { from: "2025-12-20", to: undefined },
		});
	});

	it("never sends a To before the From, which the URL would drop", () => {
		const url = { from: "2025-12-10", to: "2025-12-31" };
		// Typing 15 into the day over the 31st passes through the 1st.
		expect(
			dateDraftVerdict({ from: "2025-12-10", to: "2025-12-01" }, url),
		).toEqual({ send: null, toError: TO_ORDER });
		expect(
			dateDraftVerdict({ from: "2025-12-10", to: "2025-12-15" }, url),
		).toEqual({ send: { from: "2025-12-10", to: "2025-12-15" } });
		expect(
			dateDraftVerdict({ from: "2026-01-05", to: "2025-12-31" }, url),
		).toEqual({ send: null, toError: TO_ORDER });
	});

	it("sends a held To once the From moves before it, and the same day again after a heal", () => {
		expect(
			dateDraftVerdict(
				{ from: "2025-11-01", to: "2025-12-01" },
				{ from: "2025-12-10" },
			),
		).toEqual({ send: { from: "2025-11-01", to: "2025-12-01" } });
		expect(dateDraftVerdict({ from: "", to: "2025-12-01" }, {})).toEqual({
			send: { from: undefined, to: "2025-12-01" },
		});
	});

	it("clears a bound on an empty box, holds a day the calendar lacks, and sends nothing unchanged", () => {
		expect(
			dateDraftVerdict({ from: "", to: "" }, { from: "2025-12-10" }),
		).toEqual({
			send: { from: undefined, to: undefined },
		});
		expect(
			dateDraftVerdict({ from: "2026-02-30", to: "" }, { from: "2025-12-10" }),
		).toEqual({ send: null });
		expect(
			dateDraftVerdict({ from: "2025-12-10", to: "" }, { from: "2025-12-10" }),
		).toEqual({ send: null });
	});

	it("keeps the URL's bound while a box is partly filled, which it reports as empty", () => {
		expect(
			dateDraftVerdict(
				{ from: null, to: "2029-12-01" },
				{ from: "2030-01-01" },
			),
		).toEqual({ send: null, toError: TO_ORDER });
		expect(
			dateDraftVerdict({ from: null, to: "" }, { from: "2025-12-10" }),
		).toEqual({
			send: null,
		});
	});
});
