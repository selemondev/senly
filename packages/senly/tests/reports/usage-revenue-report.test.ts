import { describe, expect, it } from "vitest";

import { buildUsageRevenueReport } from "@/core/reports/build";
import type { DBAdapter } from "@/core/types/db/adapter";

type Clause = { field: string; value: unknown; operator?: string };

const UUID = (tail: number) =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;
const API = UUID(1);
const SMS = UUID(2);

const unix = (iso: string) => Date.parse(iso) / 1000;

const invoices = [
	{
		id: UUID(10),
		status: "PAID",
		currency: "KES",
		finalized_at: new Date("2026-01-31T23:00:00Z"),
	},
	{
		id: UUID(11),
		status: "OPEN",
		currency: "KES",
		finalized_at: new Date("2026-01-15T09:00:00Z"),
	},
	{
		id: UUID(12),
		status: "VOID",
		currency: "KES",
		finalized_at: new Date("2026-01-20T09:00:00Z"),
	},
	{
		id: UUID(13),
		status: "PAID",
		currency: "KES",
		finalized_at: new Date("2026-02-02T09:00:00Z"),
	},
	{
		id: UUID(14),
		status: "PAID",
		currency: "USD",
		finalized_at: new Date("2026-01-18T09:00:00Z"),
	},
];

const lines = [
	{ invoice_id: UUID(10), meter_id: API, quantity: 1_200, amount: 12_000 },
	{ invoice_id: UUID(10), meter_id: null, quantity: 1, amount: 99_000 },
	{ invoice_id: UUID(11), meter_id: API, quantity: 300, amount: 3_000 },
	{ invoice_id: UUID(11), meter_id: SMS, quantity: 50, amount: 7_500 },
	{ invoice_id: UUID(12), meter_id: SMS, quantity: 999, amount: 99_999 },
	{ invoice_id: UUID(13), meter_id: API, quantity: 10, amount: 100 },
	{ invoice_id: UUID(14), meter_id: API, quantity: 400, amount: 800 },
];

const matches = (row: Record<string, unknown>, clause: Clause) => {
	const actual = row[clause.field];
	switch (clause.operator) {
		case "in":
			return (clause.value as unknown[]).includes(actual);
		case "gte":
			return (actual as Date) >= (clause.value as Date);
		case "lt":
			return (actual as Date) < (clause.value as Date);
		case "gt":
			return (actual as string) > (clause.value as string);
		case "ne":
			return actual !== clause.value;
		default:
			return actual === clause.value;
	}
};

const adapter = {
	findMany: async (input: {
		model: string;
		where?: Clause[];
		limit?: number;
	}) => {
		const source: Record<string, unknown>[] =
			input.model === "invoices"
				? invoices
				: input.model === "meters"
					? [
							{ id: API, name: "API calls" },
							{ id: SMS, name: "SMS sent" },
						]
					: [];
		return source
			.filter((row) =>
				(input.where ?? []).every((clause) => matches(row, clause)),
			)
			.sort((a, b) => String(a.id).localeCompare(String(b.id)))
			.slice(0, input.limit);
	},
	sumBy: async (input: {
		model: string;
		groupBy: string;
		field: string;
		where?: Clause[];
	}) => {
		const sums = new Map<string, number>();
		for (const line of lines) {
			const row = line as unknown as Record<string, unknown>;
			if (!(input.where ?? []).every((clause) => matches(row, clause))) {
				continue;
			}
			const key = String(row[input.groupBy]);
			sums.set(key, (sums.get(key) ?? 0) + Number(row[input.field]));
		}
		return [...sums].map(([key, sum]) => ({ key, sum }));
	},
} as unknown as DBAdapter;

const request = {
	start: unix("2026-01-01T00:00:00Z"),
	end: unix("2026-03-01T00:00:00Z"),
	interval: "month" as const,
};
const NOW = unix("2026-03-05T00:00:00Z");

describe("buildUsageRevenueReport", () => {
	it("lists billed units and amount per period, currency and meter without summing across currencies", async () => {
		const report = await buildUsageRevenueReport(adapter, request, NOW);

		expect(report).toMatchObject({
			object: "usage_revenue_report",
			interval: "month",
		});
		expect("currency" in report).toBe(false);
		expect(report.data).toEqual([
			{
				period_start: unix("2026-01-01T00:00:00Z"),
				period_end: unix("2026-02-01T00:00:00Z"),
				currency: "KES",
				meter_id: `mtr_${API}`,
				meter_name: "API calls",
				billed_units: 1_500,
				billed_amount: 15_000,
			},
			{
				period_start: unix("2026-01-01T00:00:00Z"),
				period_end: unix("2026-02-01T00:00:00Z"),
				currency: "KES",
				meter_id: `mtr_${SMS}`,
				meter_name: "SMS sent",
				billed_units: 50,
				billed_amount: 7_500,
			},
			{
				period_start: unix("2026-01-01T00:00:00Z"),
				period_end: unix("2026-02-01T00:00:00Z"),
				currency: "USD",
				meter_id: `mtr_${API}`,
				meter_name: "API calls",
				billed_units: 400,
				billed_amount: 800,
			},
			{
				period_start: unix("2026-02-01T00:00:00Z"),
				period_end: unix("2026-03-01T00:00:00Z"),
				currency: "KES",
				meter_id: `mtr_${API}`,
				meter_name: "API calls",
				billed_units: 10,
				billed_amount: 100,
			},
		]);
	});

	it("skips void invoices and lines without a meter", async () => {
		const report = await buildUsageRevenueReport(adapter, request, NOW);

		const kesTotal = report.data
			.filter((row) => row.currency === "KES")
			.reduce((sum, row) => sum + row.billed_amount, 0);
		const usdTotal = report.data
			.filter((row) => row.currency === "USD")
			.reduce((sum, row) => sum + row.billed_amount, 0);
		expect(kesTotal).toBe(12_000 + 3_000 + 7_500 + 100);
		expect(usdTotal).toBe(800);
	});

	it("returns no rows for a period without usage lines", async () => {
		const report = await buildUsageRevenueReport(
			adapter,
			{
				start: unix("2025-01-01T00:00:00Z"),
				end: unix("2025-02-01T00:00:00Z"),
				interval: "month",
			},
			NOW,
		);

		expect(report.data).toEqual([]);
	});
});
