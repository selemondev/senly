import { describe, expect, it } from "vitest";

import { prorateRemainingPeriod } from "@/core/db/adapters/internal/invoice-pricing";
import {
	firstBillingPeriod,
	nextBillingPeriodEnd,
} from "@/core/subscriptions/billing-period";

describe("billing-period dayOfMonth termination and DST fall-back invariants", () => {
	it("terminates and strictly advances across all dayOfMonth (28..31) x interval x count x month x leap/century matrices", () => {
		const years = [2026, 2028, 2099];
		const days = [28, 29, 30, 31];
		const cadences: ReadonlyArray<{
			interval: "MONTH" | "YEAR";
			count: number;
		}> = [
			{ interval: "MONTH", count: 1 },
			{ interval: "MONTH", count: 2 },
			{ interval: "MONTH", count: 3 },
			{ interval: "MONTH", count: 4 },
			{ interval: "MONTH", count: 6 },
			{ interval: "MONTH", count: 12 },
			{ interval: "YEAR", count: 1 },
			{ interval: "YEAR", count: 2 },
		];

		let checked = 0;
		for (const year of years) {
			for (let month = 1; month <= 12; month += 1) {
				const start = new Date(Date.UTC(year, month - 1, 1, 9, 0, 0));
				for (const dayOfMonth of days) {
					for (const { interval, count } of cadences) {
						const first = firstBillingPeriod({
							start,
							trialEnd: null,
							anchor: null,
							dayOfMonth,
							interval,
							intervalCount: count,
							zone: "UTC",
						});
						expect(first.periodEnd.getTime()).toBeGreaterThan(
							first.periodStart.getTime(),
						);
						expect(first.fullPeriodStart.getTime()).toBeLessThan(
							first.periodEnd.getTime(),
						);
						let end = first.periodEnd;
						for (let step = 0; step < 6; step += 1) {
							const next = nextBillingPeriodEnd(
								first.anchor,
								end,
								interval,
								count,
								"UTC",
							);
							expect(next.getTime()).toBeGreaterThan(end.getTime());
							end = next;
						}
						checked += 1;
					}
				}
			}
		}
		expect(checked).toBe(years.length * 12 * days.length * cadences.length);
	});

	it("preserves positive periods and advances renewals when anchor falls in the second ambiguous DST hour", () => {
		const zones = [
			{
				zone: "America/New_York",
				start: new Date("2026-11-01T06:00:00.000Z"),
				anchor: new Date("2026-11-01T06:30:00.000Z"),
			},
			{
				zone: "Europe/London",
				start: new Date("2026-10-25T01:00:00.000Z"),
				anchor: new Date("2026-10-25T01:30:00.000Z"),
			},
			{
				zone: "Australia/Sydney",
				start: new Date("2026-04-04T16:00:00.000Z"),
				anchor: new Date("2026-04-04T16:30:00.000Z"),
			},
		];

		for (const { zone, start, anchor } of zones) {
			for (const interval of ["DAY", "WEEK", "MONTH", "YEAR"] as const) {
				const first = firstBillingPeriod({
					start,
					trialEnd: null,
					anchor,
					dayOfMonth: null,
					interval,
					intervalCount: 1,
					zone,
				});
				expect(first.periodEnd.getTime()).toBe(anchor.getTime());
				expect(first.periodEnd.getTime()).toBeGreaterThan(
					first.periodStart.getTime(),
				);
				expect(first.fullPeriodStart.getTime()).toBeLessThan(
					first.periodStart.getTime(),
				);

				let end = first.periodEnd;
				for (let step = 0; step < 12; step += 1) {
					const next = nextBillingPeriodEnd(
						first.anchor,
						end,
						interval,
						1,
						zone,
					);
					expect(next.getTime()).toBeGreaterThan(end.getTime());
					end = next;
				}
			}
		}
	});

	it("bills 100% of the first period for un-anchored subscriptions started in the second ambiguous DST hour", () => {
		const cases = [
			{
				zone: "America/New_York",
				start: new Date("2026-11-01T06:30:00.000Z"),
			},
			{
				zone: "Europe/London",
				start: new Date("2026-10-25T01:30:00.000Z"),
			},
			{
				zone: "Australia/Sydney",
				start: new Date("2026-04-04T16:30:00.000Z"),
			},
		];

		for (const { zone, start } of cases) {
			for (const interval of ["DAY", "WEEK", "MONTH", "YEAR"] as const) {
				const first = firstBillingPeriod({
					start,
					trialEnd: null,
					anchor: null,
					dayOfMonth: null,
					interval,
					intervalCount: 1,
					zone,
				});
				expect(first.fullPeriodStart.getTime()).toBe(
					first.periodStart.getTime(),
				);
				expect(first.periodEnd.getTime()).toBeGreaterThan(
					first.periodStart.getTime(),
				);
				expect(
					prorateRemainingPeriod(
						10_000,
						first.fullPeriodStart,
						first.periodEnd,
						start,
					),
				).toBe(10_000);
			}
		}
	});
});
