import { describe, expect, it } from "vitest";

import { buildLedgerBalances } from "@/core/ledger/balances";
import { buildRevenueReport } from "@/core/reports/build";
import { ledgerBalanceRequestSchema } from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";

type Row = {
	account: string;
	direction: string;
	amount: number;
	created_at: Date;
};

const row = (
	account: string,
	direction: string,
	amount: number,
	at: string,
): Row => ({ account, direction, amount, created_at: new Date(at) });

const rows: Row[] = [
	row("MPESA_CLEARING", "DEBIT", 150_000, "2026-01-10T08:00:00Z"),
	row("REVENUE", "CREDIT", 129_310, "2026-01-10T08:00:00Z"),
	row("VAT_PAYABLE", "CREDIT", 20_690, "2026-01-10T08:00:00Z"),
	row("MPESA_CLEARING", "CREDIT", 50_000, "2026-01-20T08:00:00Z"),
	row("REVENUE", "DEBIT", 43_103, "2026-01-20T08:00:00Z"),
	row("VAT_PAYABLE", "DEBIT", 6_897, "2026-01-20T08:00:00Z"),
	row("MPESA_CLEARING", "DEBIT", 70_000, "2026-02-03T08:00:00Z"),
	row("REVENUE", "CREDIT", 70_000, "2026-02-03T08:00:00Z"),
];

const adapterOver = (entries: Row[]) =>
	({
		sumBy: async (input: {
			model: string;
			groupBy: string;
			field: string;
			where?: { field: string; value: unknown; operator?: string }[];
		}) => {
			if (input.model !== "ledger_entries") return [];
			const sums = new Map<string, number>();
			for (const entry of entries) {
				const matches = (input.where ?? []).every((clause) => {
					const actual = (entry as unknown as Record<string, unknown>)[
						clause.field
					];
					if (clause.operator === "gte") {
						return (actual as Date) >= (clause.value as Date);
					}
					if (clause.operator === "lt") {
						return (actual as Date) < (clause.value as Date);
					}
					return actual === clause.value;
				});
				if (!matches) continue;
				const key = String(
					(entry as unknown as Record<string, unknown>)[input.groupBy],
				);
				sums.set(key, (sums.get(key) ?? 0) + entry.amount);
			}
			return [...sums].map(([key, sum]) => ({ key, sum }));
		},
	}) as unknown as DBAdapter;

const unix = (iso: string) => Date.parse(iso) / 1000;
const JANUARY = {
	created_gte: unix("2026-01-01T00:00:00Z"),
	created_lt: unix("2026-02-01T00:00:00Z"),
};

describe("buildLedgerBalances", () => {
	it("returns debit, credit and net for each account in the range", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), JANUARY);

		expect(report).toMatchObject({
			object: "ledger_balance_report",
			currency: "KES",
			...JANUARY,
		});
		const vat = report.data.find((entry) => entry.account === "VAT_PAYABLE");
		expect(vat).toEqual({
			account: "VAT_PAYABLE",
			debit: 6_897,
			credit: 20_690,
			net: 13_793,
		});
		const clearing = report.data.find(
			(entry) => entry.account === "MPESA_CLEARING",
		);
		expect(clearing).toEqual({
			account: "MPESA_CLEARING",
			debit: 150_000,
			credit: 50_000,
			net: -100_000,
		});
	});

	it("lists all eleven accounts", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), JANUARY);

		expect(report.data.map((entry) => entry.account)).toEqual([
			"MPESA_CLEARING",
			"CUSTOMER_RECEIVABLE",
			"REVENUE",
			"DEFERRED_REVENUE",
			"REFUNDS_PAYABLE",
			"CREDITS_LIABILITY",
			"VAT_PAYABLE",
			"CUSTOMER_BALANCE",
			"MPESA_B2C_UTILITY",
			"PAYOUTS_PAYABLE",
			"MPESA_FEES",
		]);
	});

	it("returns zero for every account when the range has no entries", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {
			created_gte: unix("2025-01-01T00:00:00Z"),
			created_lt: unix("2025-02-01T00:00:00Z"),
		});

		expect(report.data).toHaveLength(11);
		expect(
			report.data.every(
				(entry) => entry.debit === 0 && entry.credit === 0 && entry.net === 0,
			),
		).toBe(true);
	});

	it("sums every entry when no range is given", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {});

		expect(report).toMatchObject({ created_gte: null, created_lt: null });
		expect(
			report.data.find((entry) => entry.account === "MPESA_CLEARING")?.debit,
		).toBe(220_000);
	});

	it("matches payments_collected of the revenue report for the same range", async () => {
		const adapter = adapterOver(rows);
		const balances = await buildLedgerBalances(adapter, JANUARY);
		const revenue = await buildRevenueReport(
			adapter,
			{
				start: JANUARY.created_gte,
				end: JANUARY.created_lt,
				interval: "month",
			},
			unix("2026-03-01T00:00:00Z"),
		);

		expect(revenue.data).toHaveLength(1);
		expect(
			balances.data.find((entry) => entry.account === "MPESA_CLEARING")?.debit,
		).toBe(revenue.data[0]?.payments_collected);
	});
});

describe("ledgerBalanceRequestSchema", () => {
	it("refuses a range that ends before it starts", () => {
		const result = ledgerBalanceRequestSchema.safeParse({
			created_gte: 200,
			created_lt: 100,
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["created_gte"]);
	});

	it("accepts a missing range", () => {
		expect(ledgerBalanceRequestSchema.safeParse({}).success).toBe(true);
	});
});
