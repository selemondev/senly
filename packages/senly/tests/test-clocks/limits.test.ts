import { describe, expect, it } from "vitest";

import { latestAllowedAdvance } from "@/core/test-clocks";

describe("latestAllowedAdvance", () => {
	it("allows two monthly periods from Jan 31: Mar 31", () => {
		expect(
			latestAllowedAdvance({
				frozenTime: new Date("2030-01-31T00:00:00Z"),
				zone: "UTC",
				shortestInterval: { interval: "month", count: 1 },
			}),
		).toEqual({
			at: new Date("2030-03-31T00:00:00Z"),
			limit: "two_billing_periods",
		});
	});

	it("allows two weekly periods: 14 days", () => {
		expect(
			latestAllowedAdvance({
				frozenTime: new Date("2030-01-01T12:00:00Z"),
				zone: "UTC",
				shortestInterval: { interval: "week", count: 1 },
			}),
		).toEqual({
			at: new Date("2030-01-15T12:00:00Z"),
			limit: "two_billing_periods",
		});
	});

	it("counts interval_count: two quarterly periods are six months", () => {
		expect(
			latestAllowedAdvance({
				frozenTime: new Date("2030-08-31T00:00:00Z"),
				zone: "UTC",
				shortestInterval: { interval: "month", count: 3 },
			}).at,
		).toEqual(new Date("2031-02-28T00:00:00Z"));
	});

	it("allows two years without subscriptions", () => {
		expect(
			latestAllowedAdvance({
				frozenTime: new Date("2030-01-01T00:00:00Z"),
				zone: "UTC",
				shortestInterval: null,
			}),
		).toEqual({ at: new Date("2032-01-01T00:00:00Z"), limit: "two_years" });
	});
});
