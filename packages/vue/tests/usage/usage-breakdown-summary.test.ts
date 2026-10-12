import {
	UsageBreakdown as ReactUsageBreakdown,
	type UsageBreakdownProps as ReactUsageBreakdownProps,
	UsageSummary as ReactUsageSummary,
	type UsageSummaryProps as ReactUsageSummaryProps,
} from "@senly/react";
import { createElement } from "react";
import { describe, it } from "vitest";
import { h } from "vue";

import {
	UsageBreakdown,
	type UsageBreakdownProps,
	UsageSummary,
	type UsageSummaryProps,
} from "../../src/components/usage";
import { expectSameDom } from "./dom";

const items = [
	{
		id: "api",
		name: "API calls",
		unit: "calls",
		used: 12_400,
		included: 10_000,
		unitPrice: 0.5,
		per: 1_000,
	},
	{
		id: "sms",
		name: "SMS",
		unit: "messages",
		used: 320,
		unitPrice: 0.8,
	},
	{
		id: "seats",
		name: "Seats",
		unit: "seats",
		used: 4,
		included: 5,
		unitPrice: 10,
	},
];

const format = { style: "currency", currency: "USD" } as const;

const compareBreakdown = (
	props: ReactUsageBreakdownProps & UsageBreakdownProps,
) =>
	expectSameDom(createElement(ReactUsageBreakdown, props), () =>
		h(UsageBreakdown, props),
	);

const compareSummary = (props: ReactUsageSummaryProps & UsageSummaryProps) =>
	expectSameDom(createElement(ReactUsageSummary, props), () =>
		h(UsageSummary, props),
	);

describe("UsageBreakdown parity", () => {
	it("with a plan and a period", async () => {
		await compareBreakdown({
			items,
			period: "Jun 1 – Jun 30",
			plan: { name: "Pro", price: 29 },
			format,
			locales: "en-US",
		});
	});

	it("usage charges only", async () => {
		await compareBreakdown({
			items,
			labels: { title: "This month" },
		});
	});

	it("empty", async () => {
		await compareBreakdown({ items: [] });
	});
});

describe("UsageSummary parity", () => {
	const period = {
		elapsedDays: 12,
		totalDays: 30,
		label: "Jun 1 – Jun 30",
		resetsOn: "Jul 1",
	};

	it("with a plan price and a comparison", async () => {
		await compareSummary({
			spend: 120,
			planPrice: 29,
			period,
			comparison: { label: "last month", spend: 100, bill: 160 },
			format,
			locales: "en-US",
		});
	});

	it("with notes overriding the defaults", async () => {
		await compareSummary({
			spend: 0,
			period: { elapsedDays: 29, totalDays: 30 },
			notes: { spend: "Billed in arrears", period: "Custom period" },
			comparison: { label: "last month", spend: 0 },
		});
	});

	it("without a period note", async () => {
		await compareSummary({
			spend: 50,
			projectedUsage: 75,
			period: { elapsedDays: 0, totalDays: 0 },
		});
	});
});
