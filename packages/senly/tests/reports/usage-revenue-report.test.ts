import { describe, expect, it } from "vitest";

import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import { buildUsageRevenueReport } from "@/core/reports/build";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

type FixtureValue = string | number | Date | null;
type FixtureRow = Record<string, FixtureValue>;

const isString = (
	value: FixtureValue | Where["value"] | undefined,
): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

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

const matches = (row: FixtureRow, clause: Where) => {
	const actual = row[clause.field];
	switch (clause.operator) {
		case "in":
			return (
				Array.isArray(clause.value) &&
				clause.value.some((entry) => entry === actual)
			);
		case "gte":
			return (
				actual instanceof Date &&
				clause.value instanceof Date &&
				actual >= clause.value
			);
		case "lt":
			return (
				actual instanceof Date &&
				clause.value instanceof Date &&
				actual < clause.value
			);
		case "gt":
			return (
				isString(actual) && isString(clause.value) && actual > clause.value
			);
		case "ne":
			return actual !== clause.value;
		default:
			return actual === clause.value;
	}
};

const adapter = partialFake<DBAdapter>({
	findMany: async <M extends ModelName>(input: {
		model: M;
		where?: Where[];
		limit?: number;
	}) => {
		const source: FixtureRow[] =
			input.model === "invoices"
				? invoices
				: input.model === "invoice_line_items"
					? lines
					: input.model === "meters"
						? [
								{ id: API, name: "API calls" },
								{ id: SMS, name: "SMS sent" },
							]
						: [];
		const rows = source
			.filter((row) =>
				(input.where ?? []).every((clause) => matches(row, clause)),
			)
			.sort((a, b) => String(a.id).localeCompare(String(b.id)))
			.slice(0, input.limit);
		// SAFETY: each fixture table matches the columns buildUsageRevenueReport selects for model M.
		return rows as ModelMap[M]["select"][];
	},
});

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
