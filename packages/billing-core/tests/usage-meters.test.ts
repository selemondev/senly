import { describe, expect, it } from "vitest";

import { formatNumber } from "../src/format";
import {
	meterView,
	metersNearLimit,
	sharedResetDate,
	type UsageMeter,
} from "../src/usage-meters";

const meter = (overrides: Partial<UsageMeter> = {}): UsageMeter => ({
	id: "calls",
	name: "API calls",
	used: 500,
	limit: 1000,
	unit: "calls",
	...overrides,
});

describe("sharedResetDate", () => {
	it("returns the date only when every meter shares it", () => {
		expect(sharedResetDate([])).toBeUndefined();
		expect(
			sharedResetDate([
				meter({ resetsOn: "1 May" }),
				meter({ resetsOn: "1 May" }),
			]),
		).toBe("1 May");
		expect(
			sharedResetDate([
				meter({ resetsOn: "1 May" }),
				meter({ resetsOn: "2 May" }),
			]),
		).toBeUndefined();
		expect(
			sharedResetDate([meter({ resetsOn: "1 May" }), meter()]),
		).toBeUndefined();
	});
});

describe("metersNearLimit", () => {
	it("flags meters at 80% of their limit and ignores unlimited ones", () => {
		expect(metersNearLimit([meter({ used: 799 })])).toBe(false);
		expect(metersNearLimit([meter({ used: 800 })])).toBe(true);
		expect(metersNearLimit([meter({ used: 10_000, limit: undefined })])).toBe(
			false,
		);
	});
});

describe("meterView", () => {
	it("describes a limited meter", () => {
		expect(meterView(meter({ used: 1500 }), formatNumber)).toEqual({
			tone: "critical",
			ratio: 1.5,
			used: formatNumber(1500),
			limit: formatNumber(1000),
			valueText: `${formatNumber(1500)} of ${formatNumber(1000)} calls`,
			status: "Limit reached",
			width: "100%",
		});
		expect(meterView(meter({ used: 333 }), formatNumber).status).toBe(
			"33% used",
		);
	});

	it.each([
		[40, 0, "40 credits left · 0 billable"],
		[1, 0, "1 credit left · 0 billable"],
		[0, 60, "0 credits left · 60 billable"],
	] as const)(
		"shows %i remaining credits without assuming a usage limit",
		(availableCredits, billableUsage, status) => {
			const usage = meter({
				used: 100,
				limit: undefined,
				availableCredits,
				billableUsage,
			});
			expect(meterView(usage, String)).toMatchObject({
				tone: "default",
				ratio: null,
				status,
				valueText: `100 calls used, ${status}`,
			});
			expect(metersNearLimit([usage])).toBe(false);
		},
	);

	it("describes an unlimited meter", () => {
		const view = meterView(meter({ limit: undefined }), String);
		expect(view).toMatchObject({
			tone: "unlimited",
			ratio: null,
			limit: undefined,
			valueText: "500 calls, no limit",
			status: "No limit",
		});
	});
});
