import { describe, expect, it } from "vitest";

import {
	type BillingInterval,
	monthlyShare,
	addShares,
	roundMonthly,
	mrrMovements,
	reportPeriods,
} from "@/core/reports/mrr";

const utc = (iso: string) => Date.parse(iso) / 1000;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

const boundaries = (periods: Array<{ start: number; end: number }>) =>
	periods.map((period) => [iso(period.start), iso(period.end)]);

describe("reportPeriods", () => {
	it("starts every month period on the 31st or the last day of a shorter month", () => {
		const periods = reportPeriods({
			start: utc("2025-01-31T09:30:00Z"),
			end: utc("2025-06-30T09:30:00Z"),
			interval: "month",
		});

		expect(boundaries(periods)).toEqual([
			["2025-01-31T09:30:00.000Z", "2025-02-28T09:30:00.000Z"],
			["2025-02-28T09:30:00.000Z", "2025-03-31T09:30:00.000Z"],
			["2025-03-31T09:30:00.000Z", "2025-04-30T09:30:00.000Z"],
			["2025-04-30T09:30:00.000Z", "2025-05-31T09:30:00.000Z"],
			["2025-05-31T09:30:00.000Z", "2025-06-30T09:30:00.000Z"],
		]);
	});

	it("ends February on the 29th in a leap year", () => {
		const periods = reportPeriods({
			start: utc("2024-01-31T00:00:00Z"),
			end: utc("2024-03-31T00:00:00Z"),
			interval: "month",
		});

		expect(boundaries(periods)).toEqual([
			["2024-01-31T00:00:00.000Z", "2024-02-29T00:00:00.000Z"],
			["2024-02-29T00:00:00.000Z", "2024-03-31T00:00:00.000Z"],
		]);
	});

	it("keeps month periods joined with no gap and no overlap across a year", () => {
		const periods = reportPeriods({
			start: utc("2025-01-31T00:00:00Z"),
			end: utc("2026-01-31T00:00:00Z"),
			interval: "month",
		});

		expect(periods).toHaveLength(12);
		for (const [index, period] of periods.entries()) {
			expect(period.end).toBeGreaterThan(period.start);
			if (index > 0) expect(period.start).toBe(periods[index - 1]!.end);
		}
		expect(periods.at(-1)!.end).toBe(utc("2026-01-31T00:00:00Z"));
	});

	it("makes the last month period shorter when end falls inside it", () => {
		const periods = reportPeriods({
			start: utc("2025-01-31T00:00:00Z"),
			end: utc("2025-03-10T12:00:00Z"),
			interval: "month",
		});

		expect(boundaries(periods)).toEqual([
			["2025-01-31T00:00:00.000Z", "2025-02-28T00:00:00.000Z"],
			["2025-02-28T00:00:00.000Z", "2025-03-10T12:00:00.000Z"],
		]);
	});

	it("counts weeks as 604,800 seconds from start and shortens the last one", () => {
		const start = utc("2025-03-05T10:00:00Z");
		const end = start + 15 * 86_400;
		const periods = reportPeriods({ start, end, interval: "week" });

		expect(periods).toEqual([
			{ start, end: start + 604_800 },
			{ start: start + 604_800, end: start + 2 * 604_800 },
			{ start: start + 2 * 604_800, end },
		]);
		expect(end - periods.at(-1)!.start).toBe(86_400);
	});

	it("counts days as 86,400 seconds from start, not from UTC midnight", () => {
		const start = utc("2025-03-05T10:00:00Z");
		const end = start + 2 * 86_400 + 3_600;
		const periods = reportPeriods({ start, end, interval: "day" });

		expect(boundaries(periods)).toEqual([
			["2025-03-05T10:00:00.000Z", "2025-03-06T10:00:00.000Z"],
			["2025-03-06T10:00:00.000Z", "2025-03-07T10:00:00.000Z"],
			["2025-03-07T10:00:00.000Z", "2025-03-07T11:00:00.000Z"],
		]);
	});

	it("makes no period when end equals start", () => {
		expect(
			reportPeriods({ start: 1_000, end: 1_000, interval: "day" }),
		).toEqual([]);
	});

	it("returns one period past the limit so a caller can refuse the range", () => {
		const start = utc("2025-01-01T00:00:00Z");
		const atLimit = reportPeriods({
			start,
			end: start + 366 * 86_400,
			interval: "day",
			limit: 366,
		});
		const pastLimit = reportPeriods({
			start,
			end: start + 367 * 86_400,
			interval: "day",
			limit: 366,
		});
		const farPast = reportPeriods({
			start,
			end: start + 5_000 * 86_400,
			interval: "day",
			limit: 366,
		});

		expect(atLimit).toHaveLength(366);
		expect(pastLimit).toHaveLength(367);
		expect(farPast).toHaveLength(367);
	});
});

describe("monthly equivalents", () => {
	const monthlyAmount = (
		amount: number,
		interval: BillingInterval,
		count: number | null,
	) => {
		const share = monthlyShare(amount, interval, count);
		return Number(share.numerator) / Number(share.denominator);
	};
	it("rounds once after combining fractional shares at the safe limit", () => {
		const whole = monthlyShare(Number.MAX_SAFE_INTEGER - 1, "MONTH", 1);
		const third = monthlyShare(1, "MONTH", 3);
		expect(roundMonthly(addShares(whole, third))).toBe(
			Number.MAX_SAFE_INTEGER - 1,
		);
		expect(roundMonthly(addShares(addShares(whole, third), third))).toBe(
			Number.MAX_SAFE_INTEGER,
		);
		expect(() =>
			roundMonthly(monthlyShare(Number.MAX_SAFE_INTEGER, "DAY", 1)),
		).toThrow();
	});

	it("counts a yearly KES 12,000 price as KES 1,000 a month", () => {
		expect(monthlyAmount(1_200_000, "YEAR", 1)).toBe(100_000);
	});

	it("keeps a monthly price as it is", () => {
		expect(monthlyAmount(250_000, "MONTH", 1)).toBe(250_000);
		expect(monthlyAmount(250_000, "MONTH", null)).toBe(250_000);
	});

	it("spreads a price charged every 3 months over 3 months", () => {
		expect(monthlyAmount(900_000, "MONTH", 3)).toBe(300_000);
	});

	it("spreads a price charged every 2 years over 24 months", () => {
		expect(monthlyAmount(2_400_000, "YEAR", 2)).toBe(100_000);
	});

	it("scales a weekly price by 52 weeks over 12 months", () => {
		expect(monthlyAmount(10_000, "WEEK", 1)).toBeCloseTo((10_000 * 52) / 12, 6);
	});

	it("scales a price charged every 2 weeks to half the weekly figure", () => {
		expect(monthlyAmount(20_000, "WEEK", 2)).toBeCloseTo((10_000 * 52) / 12, 6);
	});

	it("scales a daily price by 365 days over 12 months", () => {
		expect(monthlyAmount(1_000, "DAY", 1)).toBeCloseTo((1_000 * 365) / 12, 6);
	});
});

describe("mrrMovements", () => {
	it("splits new, expansion, contraction and churned MRR so they add up to net new MRR", () => {
		const start = new Map([
			["stays", 100_000],
			["grows", 100_000],
			["shrinks", 300_000],
			["leaves", 250_000],
		]);
		const end = new Map([
			["stays", 100_000],
			["grows", 180_000],
			["shrinks", 120_000],
			["arrives", 70_000],
		]);

		const movements = mrrMovements(start, end);

		expect(movements).toMatchObject({
			starting_mrr: 750_000,
			mrr: 470_000,
			new_mrr: 70_000,
			expansion_mrr: 80_000,
			contraction_mrr: 180_000,
			churned_mrr: 250_000,
			net_new_mrr: -280_000,
			customers_at_start: 4,
			active_customers: 4,
			new_customers: 1,
			churned_customers: 1,
		});
		expect(
			movements.new_mrr +
				movements.expansion_mrr -
				movements.contraction_mrr -
				movements.churned_mrr,
		).toBe(movements.net_new_mrr);
	});
});
