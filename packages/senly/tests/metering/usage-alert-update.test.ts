import { describe, expect, test } from "vitest";

import { thresholdEventKey } from "@/core/db/adapters/internal/usage-alerts";
import {
	usageAlertLimitRuleIssues,
	usageAlertUpdateSchema,
} from "@/core/schemas";

const alert = {
	id: "ua_0190a000-0000-7000-8000-000000000003",
	customer_id: "cus_0190a000-0000-7000-8000-000000000001",
	meter_id: "mtr_0190a000-0000-7000-8000-000000000002",
	subscription_item_id: null,
};

describe("threshold event key across an alert edit", () => {
	test("a UNITS threshold keeps its key when the limit changes", () => {
		const threshold = { type: "UNITS", value: 8_000 } as const;

		expect(
			thresholdEventKey({ ...alert, limit: 10_000 }, 1_700_000_000, threshold),
		).toBe(
			thresholdEventKey({ ...alert, limit: 12_000 }, 1_700_000_000, threshold),
		);
	});

	test("a PERCENT threshold keeps its key only while its units stay the same", () => {
		const threshold = { type: "PERCENT", value: 80 } as const;
		const before = thresholdEventKey(
			{ ...alert, limit: 10_000 },
			1_700_000_000,
			threshold,
		);

		expect(
			thresholdEventKey({ ...alert, limit: 10_000 }, 1_700_000_000, threshold),
		).toBe(before);
		expect(
			thresholdEventKey({ ...alert, limit: 12_000 }, 1_700_000_000, threshold),
		).not.toBe(before);
	});
});

describe("threshold event key across alerts", () => {
	test("two alerts on the same customer, meter and threshold get their own keys", () => {
		const threshold = { type: "PERCENT", value: 50 } as const;
		const other = { ...alert, id: "ua_0190a000-0000-7000-8000-000000000004" };

		expect(
			thresholdEventKey({ ...alert, limit: 10 }, 1_700_000_000, threshold),
		).not.toBe(
			thresholdEventKey({ ...other, limit: 10 }, 1_700_000_000, threshold),
		);
	});
});

describe("usage alert checks after an edit", () => {
	test.each([
		{
			name: "no limit with stop_at_limit",
			value: {
				limit: null,
				thresholds: [{ type: "UNITS" }],
				stop_at_limit: true,
			},
			paths: ["limit"],
		},
		{
			name: "no limit with a PERCENT threshold",
			value: {
				limit: null,
				thresholds: [{ type: "PERCENT" }],
				stop_at_limit: false,
			},
			paths: ["limit"],
		},
		{
			name: "no threshold and no stop_at_limit",
			value: { limit: 100, thresholds: [], stop_at_limit: false },
			paths: ["thresholds"],
		},
	] as const)("refuses $name", ({ value, paths }) => {
		expect(
			usageAlertLimitRuleIssues({
				...value,
				thresholds: [...value.thresholds],
			}).map((issue) => issue.path),
		).toEqual(paths);
	});

	test("accepts a limit change that keeps the thresholds", () => {
		expect(
			usageAlertLimitRuleIssues({
				limit: 12_000,
				thresholds: [{ type: "UNITS" }],
				stop_at_limit: false,
			}),
		).toEqual([]);
	});

	test("the update body needs at least one field", () => {
		expect(usageAlertUpdateSchema.safeParse({}).success).toBe(false);
		expect(usageAlertUpdateSchema.safeParse({ limit: 12_000 }).success).toBe(
			true,
		);
		expect(usageAlertUpdateSchema.safeParse({ limit: null }).success).toBe(
			true,
		);
	});
});
