import { describe, expect, it } from "vitest";

import {
	compareToPrevious,
	defaultUsageSummaryLabels,
	periodProgress,
	projectUsage,
	usageSummaryFormats,
} from "../src/usage-summary";

describe("projectUsage", () => {
	it("extrapolates spend over the period", () => {
		expect(projectUsage(10, { elapsedDays: 5, totalDays: 30 })).toBe(60);
	});

	it("returns spend as-is before the first day and caps elapsed at the total", () => {
		expect(projectUsage(10, { elapsedDays: 0, totalDays: 30 })).toBe(10);
		expect(projectUsage(10, { elapsedDays: 40, totalDays: 30 })).toBe(10);
	});
});

describe("periodProgress", () => {
	it("clamps elapsed days into the period", () => {
		expect(periodProgress({ elapsedDays: 40, totalDays: 30 })).toEqual({
			totalDays: 30,
			elapsedDays: 30,
			daysLeft: 0,
			elapsedRatio: 1,
		});
		expect(periodProgress({ elapsedDays: -2, totalDays: 30 })).toMatchObject({
			elapsedDays: 0,
			daysLeft: 30,
			elapsedRatio: 0,
		});
	});

	it("counts an empty period as complete", () => {
		expect(periodProgress({ elapsedDays: 0, totalDays: 0 }).elapsedRatio).toBe(
			1,
		);
	});
});

describe("compareToPrevious", () => {
	const { percent } = usageSummaryFormats("en-US", undefined);
	const comparison = { label: "last month" };

	it("returns null without a positive previous value", () => {
		const labels = defaultUsageSummaryLabels;
		expect(
			compareToPrevious(10, undefined, comparison, labels, percent),
		).toBeNull();
		expect(compareToPrevious(10, 0, comparison, labels, percent)).toBeNull();
		expect(compareToPrevious(10, 5, undefined, labels, percent)).toBeNull();
	});

	it("reports a signed percentage change", () => {
		expect(
			compareToPrevious(15, 10, comparison, defaultUsageSummaryLabels, percent),
		).toEqual({ direction: "up", text: "+50% vs last month" });
		expect(
			compareToPrevious(5, 10, comparison, defaultUsageSummaryLabels, percent),
		).toEqual({ direction: "down", text: "-50% vs last month" });
	});

	it("calls a change that rounds to 0% flat", () => {
		expect(
			compareToPrevious(
				100.4,
				100,
				comparison,
				defaultUsageSummaryLabels,
				percent,
			),
		).toEqual({ direction: "flat", text: "Same as last month" });
	});
});
