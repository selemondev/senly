import { describe, expect, it } from "vitest";

import { meterListQuerySchema } from "../../src/lanes/domain/contract";
import type { MeterUsage } from "../../src/lanes/domain/contract";
import {
	currentMonthUtc,
	initialMetersSearch,
	isCalendarDay,
	meterQueryFromSearch,
	metersSearchSchema,
	usageFiguresView,
	usagePeriodQuery,
} from "../src/routes/meters/search";

const METER = "mtr_400d0000-0000-4000-8000-000000c65d40";
const OLDER = "mtr_400d0000-0001-4000-8000-000000c65d41";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const OTHER = "cus_40010000-0000-4000-8000-000000000005";

const usage = (customerId: string): MeterUsage => ({
	meterId: METER,
	customerId,
	periodStart: "2026-09-01T00:00:00.000Z",
	periodEnd: "2026-10-01T00:00:00.000Z",
	measured: 12,
	credited: 2,
	billable: 10,
});

describe("metersSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			metersSearchSchema.parse({
				limit: "7",
				active: "maybe",
				event_name: "",
				starting_after: "cs_40090000-0000-4000-8000-000000000001",
				ending_before: "mtr_1",
				page: "0",
			}),
		).toEqual(initialMetersSearch);
	});

	it("keeps the page and filters a shared link carries", () => {
		expect(
			metersSearchSchema.parse({
				limit: "50",
				starting_after: METER,
				page: "2",
				active: "false",
				event_name: " api.call ",
			}),
		).toEqual({
			limit: 50,
			starting_after: METER,
			page: 2,
			active: false,
			event_name: "api.call",
		});
	});

	it("keeps only the older-page cursor when a url carries both", () => {
		expect(
			metersSearchSchema.parse({
				starting_after: METER,
				ending_before: OLDER,
			}),
		).toEqual({ limit: 25, starting_after: METER });
	});
});

describe("meterQueryFromSearch", () => {
	it("sends Inactive as active=false, not as no filter", () => {
		const query = meterQueryFromSearch({
			...initialMetersSearch,
			active: false,
			event_name: "api.call",
		});
		expect(query).toEqual({
			limit: 25,
			active: false,
			eventName: "api.call",
		});
		expect(meterListQuerySchema.safeParse(query).success).toBe(true);
	});

	it("sends no status or event name for an unfiltered list", () => {
		expect(meterQueryFromSearch(initialMetersSearch)).toEqual({ limit: 25 });
	});
});

describe("the usage period", () => {
	it("defaults to the calendar month the instant falls in, in UTC", () => {
		// 23:30 on 30 September at UTC−7 is already 1 October in UTC.
		expect(currentMonthUtc(new Date("2026-09-30T23:30:00-07:00"))).toEqual({
			from: "2026-10-01",
			to: "2026-10-31",
		});
		expect(currentMonthUtc(new Date("2028-02-10T12:00:00Z"))).toEqual({
			from: "2028-02-01",
			to: "2028-02-29",
		});
	});

	it("refuses a day the calendar does not have", () => {
		expect(["2026-09-30", "2028-02-29"].map(isCalendarDay)).toEqual([
			true,
			true,
		]);
		expect(
			["2026-02-30", "2026-13-01", "2026-9-1", ""].map(isCalendarDay),
		).toEqual([false, false, false, false]);
	});

	it("reads whole UTC days with the To day included", () => {
		expect(usagePeriodQuery(CUSTOMER, "2026-09-01", "2026-09-30")).toEqual({
			state: "ready",
			query: {
				customer: CUSTOMER,
				start: "2026-09-01T00:00:00.000Z",
				end: "2026-10-01T00:00:00.000Z",
			},
		});
		// One day is a period: the SDK's window is [start, end).
		expect(
			usagePeriodQuery(CUSTOMER, "2026-09-30", "2026-09-30"),
		).toMatchObject({
			state: "ready",
			query: { end: "2026-10-01T00:00:00.000Z" },
		});
	});

	it("waits for a customer, and names a period it cannot send", () => {
		expect(usagePeriodQuery(null, "2026-09-01", "2026-09-30")).toEqual({
			state: "idle",
		});
		expect(usagePeriodQuery(CUSTOMER, "2026-09-30", "2026-09-01")).toEqual({
			state: "invalid",
			to: "Choose a To date on or after the From date",
		});
		expect(usagePeriodQuery(CUSTOMER, "", "2026-02-30")).toEqual({
			state: "invalid",
			from: "Enter a date",
			to: "Enter a date",
		});
	});
});

describe("usageFiguresView", () => {
	const ready = usagePeriodQuery(CUSTOMER, "2026-09-01", "2026-09-30");
	const backwards = usagePeriodQuery(CUSTOMER, "2026-09-30", "2026-09-01");

	it("keeps the chosen customer's last figures while the period is retyped", () => {
		expect(
			usageFiguresView(CUSTOMER, backwards, {
				data: usage(CUSTOMER),
				isPlaceholderData: true,
			}),
		).toEqual({ state: "shown", usage: usage(CUSTOMER) });
	});

	it("never shows another customer's figures under an invalid period", () => {
		expect(
			usageFiguresView(OTHER, usagePeriodQuery(OTHER, "", "2026-09-30"), {
				data: usage(CUSTOMER),
				isPlaceholderData: true,
			}),
		).toEqual({ state: "fix-period" });
	});

	it("asks for a valid period rather than load forever when nothing was read", () => {
		expect(
			usageFiguresView(CUSTOMER, backwards, {
				data: undefined,
				isPlaceholderData: false,
			}),
		).toEqual({ state: "fix-period" });
	});

	it("loads, rather than show the last read, once a new period is sent", () => {
		expect(
			usageFiguresView(CUSTOMER, ready, {
				data: usage(CUSTOMER),
				isPlaceholderData: true,
			}),
		).toEqual({ state: "loading" });
		expect(
			usageFiguresView(CUSTOMER, ready, {
				data: usage(CUSTOMER),
				isPlaceholderData: false,
			}),
		).toEqual({ state: "shown", usage: usage(CUSTOMER) });
	});

	it("waits for a customer before anything else", () => {
		expect(
			usageFiguresView(null, usagePeriodQuery(null, "", ""), {
				data: usage(CUSTOMER),
				isPlaceholderData: true,
			}),
		).toEqual({ state: "pick-customer" });
	});
});
