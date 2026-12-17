import { describe, expect, it } from "vitest";

import {
	addBillingPeriods,
	nextBillingPeriodEnd,
} from "@/core/subscriptions/billing-period";
import {
	addZonedMonths,
	canonicalTimeZone,
	resolveBillingTimeZone,
} from "@/core/subscriptions/zoned-time";

const HOUR_MS = 60 * 60 * 1000;
const EAT = "Africa/Nairobi";
const NEW_YORK = "America/New_York";

const iso = (date: Date) => date.toISOString();

const walk = (
	anchor: Date,
	interval: string,
	count: number,
	zone: string,
	steps: number,
) => {
	const ends: Date[] = [];
	let end = anchor;
	for (let i = 0; i < steps; i += 1) {
		end = nextBillingPeriodEnd(anchor, end, interval, count, zone);
		ends.push(end);
	}
	return ends;
};

describe("billing periods in a billing zone", () => {
	it("renews a 31 Jan 00:30 EAT subscription on 28 Feb, 31 Mar and 30 Apr at 00:30 EAT", () => {
		const anchor = new Date("2027-01-30T21:30:00Z");

		expect(walk(anchor, "MONTH", 1, EAT, 3).map(iso)).toEqual([
			"2027-02-27T21:30:00.000Z",
			"2027-03-30T21:30:00.000Z",
			"2027-04-29T21:30:00.000Z",
		]);
	});

	it("keeps the local hour in New York across the March gap and moves a skipped 02:30 to 03:30", () => {
		const anchor = new Date("2027-02-14T07:30:00Z");

		expect(walk(anchor, "MONTH", 1, NEW_YORK, 2).map(iso)).toEqual([
			"2027-03-14T07:30:00.000Z",
			"2027-04-14T06:30:00.000Z",
		]);
	});

	it("takes the earlier instant when the local time repeats on 7 Nov", () => {
		const anchor = new Date("2027-10-07T05:30:00Z");

		expect(iso(addBillingPeriods(anchor, "MONTH", 1, NEW_YORK))).toBe(
			"2027-11-07T05:30:00.000Z",
		);
		expect(iso(addZonedMonths(anchor, 1, NEW_YORK))).toBe(
			"2027-11-07T05:30:00.000Z",
		);
	});

	it("makes a DAY period 23 hours long when clocks go forward", () => {
		const start = new Date("2026-03-07T17:00:00Z");
		const end = addBillingPeriods(start, "DAY", 1, NEW_YORK);

		expect((end.getTime() - start.getTime()) / HOUR_MS).toBe(23);
	});

	it("makes a DAY period 25 hours long when clocks go back", () => {
		const start = new Date("2026-11-01T04:00:00Z");
		const end = addBillingPeriods(start, "DAY", 1, NEW_YORK);

		expect((end.getTime() - start.getTime()) / HOUR_MS).toBe(25);
	});

	it("makes a WEEK period that spans a DST change one hour shorter or longer than 168 hours", () => {
		const spring = new Date("2026-03-04T17:00:00Z");
		const autumn = new Date("2026-10-29T16:00:00Z");

		expect(
			(addBillingPeriods(spring, "WEEK", 1, NEW_YORK).getTime() -
				spring.getTime()) /
				HOUR_MS,
		).toBe(167);
		expect(
			(addBillingPeriods(autumn, "WEEK", 1, NEW_YORK).getTime() -
				autumn.getTime()) /
				HOUR_MS,
		).toBe(169);
	});

	it("keeps a DAY period at exactly 24 hours in a zone without DST", () => {
		const start = new Date("2026-03-07T17:00:00Z");

		expect(
			addBillingPeriods(start, "DAY", 1, EAT).getTime() - start.getTime(),
		).toBe(24 * HOUR_MS);
	});

	it("renews a YEAR period from 29 Feb on 28 Feb of a common year", () => {
		const anchor = new Date("2028-02-29T09:00:00Z");

		expect(iso(addBillingPeriods(anchor, "YEAR", 1, "UTC"))).toBe(
			"2029-02-28T09:00:00.000Z",
		);
		expect(iso(addBillingPeriods(anchor, "YEAR", 4, "UTC"))).toBe(
			"2032-02-29T09:00:00.000Z",
		);
	});

	it("lands on the same period end from the anchor and from a late period end", () => {
		const anchor = new Date("2027-01-30T21:30:00Z");
		const march = new Date("2027-03-30T21:30:00Z");
		const expected = "2027-04-29T21:30:00.000Z";

		expect(iso(nextBillingPeriodEnd(anchor, anchor, "MONTH", 1, EAT))).toBe(
			"2027-02-27T21:30:00.000Z",
		);
		expect(iso(nextBillingPeriodEnd(anchor, march, "MONTH", 1, EAT))).toBe(
			expected,
		);
		expect(iso(addBillingPeriods(anchor, "MONTH", 3, EAT))).toBe(expected);
	});

	it("does not drift to the 28th after a short month when stepping from a late period end", () => {
		const anchor = new Date("2027-01-30T21:30:00Z");
		const february = new Date("2027-02-27T21:30:00Z");

		expect(iso(nextBillingPeriodEnd(anchor, february, "MONTH", 1, EAT))).toBe(
			"2027-03-30T21:30:00.000Z",
		);
	});

	it("steps a New York subscription from the anchor and from the March period end to the same April instant", () => {
		const anchor = new Date("2027-02-14T07:30:00Z");
		const march = new Date("2027-03-14T07:30:00Z");

		expect(iso(nextBillingPeriodEnd(anchor, march, "MONTH", 1, NEW_YORK))).toBe(
			iso(addBillingPeriods(anchor, "MONTH", 2, NEW_YORK)),
		);
	});
});

describe("billing zone resolution", () => {
	it("prefers the customer zone, then the configured zone, then Africa/Nairobi", () => {
		expect(
			resolveBillingTimeZone({
				customerTimeZone: NEW_YORK,
				defaultTimeZone: "Europe/London",
			}),
		).toBe(NEW_YORK);
		expect(
			resolveBillingTimeZone({
				customerTimeZone: null,
				defaultTimeZone: "Europe/London",
			}),
		).toBe("Europe/London");
		expect(resolveBillingTimeZone({ customerTimeZone: null })).toBe(EAT);
		expect(resolveBillingTimeZone({})).toBe(EAT);
	});

	it("falls back to Nairobi when the configured zone is not an IANA name", () => {
		expect(resolveBillingTimeZone({ defaultTimeZone: "+03:00" })).toBe(EAT);
		expect(resolveBillingTimeZone({ defaultTimeZone: "Nowhere/Land" })).toBe(
			EAT,
		);
	});

	it("canonicalises a case-variant name and refuses offsets and unknown names", () => {
		expect(canonicalTimeZone("america/new_york")).toBe(NEW_YORK);
		expect(canonicalTimeZone("+03:00")).toBeNull();
		expect(canonicalTimeZone("-05:00")).toBeNull();
		expect(canonicalTimeZone("Nowhere/Land")).toBeNull();
		expect(canonicalTimeZone("")).toBeNull();
	});
});
