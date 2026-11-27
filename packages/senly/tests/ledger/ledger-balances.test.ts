import { describe, expect, it } from "vitest";

import { buildLedgerBalances } from "@/core/ledger/balances";
import { buildRevenueReport } from "@/core/reports/build";
import { ledgerBalanceRequestSchema } from "@/core/schemas";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

type Row = {
	account: string;
	direction: string;
	amount: number;
	currency: string;
	created_at: Date;
};

const row = (
	account: string,
	direction: string,
	amount: number,
	at: string,
	currency = "KES",
): Row => ({ account, direction, amount, currency, created_at: new Date(at) });

const rows: Row[] = [
	row("PROVIDER_CLEARING", "DEBIT", 150_000, "2026-01-10T08:00:00Z"),
	row("REVENUE", "CREDIT", 129_310, "2026-01-10T08:00:00Z"),
	row("VAT_PAYABLE", "CREDIT", 20_690, "2026-01-10T08:00:00Z"),
	row("PROVIDER_CLEARING", "CREDIT", 50_000, "2026-01-20T08:00:00Z"),
	row("REVENUE", "DEBIT", 43_103, "2026-01-20T08:00:00Z"),
	row("VAT_PAYABLE", "DEBIT", 6_897, "2026-01-20T08:00:00Z"),
	row("PROVIDER_CLEARING", "DEBIT", 70_000, "2026-02-03T08:00:00Z"),
	row("REVENUE", "CREDIT", 70_000, "2026-02-03T08:00:00Z"),
	row("PROVIDER_CLEARING", "DEBIT", 9_999, "2026-01-12T08:00:00Z", "USD"),
	row("REVENUE", "CREDIT", 9_999, "2026-01-12T08:00:00Z", "USD"),
];

type GroupInput = {
	model: string;
	groupBy: string;
	where?: Where[] | undefined;
};

const groupOver = (
	entries: Row[],
	input: GroupInput,
	add: (entry: Row) => number,
) => {
	const totals = new Map<string, number>();
	if (input.model !== "ledger_entries") return totals;
	for (const entry of entries) {
		const fields = new Map<string, unknown>(Object.entries(entry));
		const matches = (input.where ?? []).every((clause) => {
			const actual = fields.get(clause.field);
			if (clause.operator === "gte" || clause.operator === "lt") {
				if (!(actual instanceof Date) || !(clause.value instanceof Date)) {
					return false;
				}
				return clause.operator === "gte"
					? actual >= clause.value
					: actual < clause.value;
			}
			return actual === clause.value;
		});
		if (!matches) continue;
		const key = String(fields.get(input.groupBy));
		totals.set(key, (totals.get(key) ?? 0) + add(entry));
	}
	return totals;
};

const adapterOver = (entries: Row[]) =>
	partialFake<DBAdapter>({
		sumBy: async (input) =>
			[...groupOver(entries, input, (entry) => entry.amount)].map(
				([key, sum]) => ({ key, sum }),
			),
		countBy: async (input) =>
			[...groupOver(entries, input, () => 1)].map(([key, count]) => ({
				key,
				count,
			})),
	});

const unix = (iso: string) => Date.parse(iso) / 1000;
const JANUARY = {
	created_gte: unix("2026-01-01T00:00:00Z"),
	created_lt: unix("2026-02-01T00:00:00Z"),
};

describe("buildLedgerBalances", () => {
	it("returns debit, credit and net per currency for each account in the range", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), JANUARY);

		expect(report).toMatchObject({
			object: "ledger_balance_report",
			...JANUARY,
		});
		const vat = report.data.find(
			(entry) => entry.currency === "KES" && entry.account === "VAT_PAYABLE",
		);
		expect(vat).toEqual({
			currency: "KES",
			account: "VAT_PAYABLE",
			debit: 6_897,
			credit: 20_690,
			net: 13_793,
		});
		const clearingKes = report.data.find(
			(entry) =>
				entry.currency === "KES" && entry.account === "PROVIDER_CLEARING",
		);
		expect(clearingKes).toEqual({
			currency: "KES",
			account: "PROVIDER_CLEARING",
			debit: 150_000,
			credit: 50_000,
			net: -100_000,
		});
		const clearingUsd = report.data.find(
			(entry) =>
				entry.currency === "USD" && entry.account === "PROVIDER_CLEARING",
		);
		expect(clearingUsd).toEqual({
			currency: "USD",
			account: "PROVIDER_CLEARING",
			debit: 9_999,
			credit: 0,
			net: -9_999,
		});
	});

	it("lists all twelve accounts per currency", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), JANUARY);

		const kesAccounts = report.data
			.filter((entry) => entry.currency === "KES")
			.map((entry) => entry.account);
		const usdAccounts = report.data
			.filter((entry) => entry.currency === "USD")
			.map((entry) => entry.account);
		const expectedAccounts = [
			"PROVIDER_CLEARING",
			"CUSTOMER_RECEIVABLE",
			"REVENUE",
			"DEFERRED_REVENUE",
			"REFUNDS_PAYABLE",
			"CREDITS_LIABILITY",
			"VAT_PAYABLE",
			"CUSTOMER_BALANCE",
			"PROVIDER_PAYOUT_FLOAT",
			"PAYOUTS_PAYABLE",
			"PROVIDER_FEES",
			"ROUNDING_DIFFERENCES",
		];
		expect(kesAccounts).toEqual(expectedAccounts);
		expect(usdAccounts).toEqual(expectedAccounts);
	});

	it("returns empty data when the range has no entries and no currency filter is given", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {
			created_gte: unix("2025-01-01T00:00:00Z"),
			created_lt: unix("2025-02-01T00:00:00Z"),
		});

		expect(report.data).toHaveLength(0);
	});

	it("returns zero for all twelve accounts when filtering to a currency with no entries in the range", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {
			currency: "USD",
			created_gte: unix("2025-01-01T00:00:00Z"),
			created_lt: unix("2025-02-01T00:00:00Z"),
		});

		expect(report.data).toHaveLength(12);
		expect(
			report.data.every(
				(entry) =>
					entry.currency === "USD" &&
					entry.debit === 0 &&
					entry.credit === 0 &&
					entry.net === 0,
			),
		).toBe(true);
	});

	it("sums every entry when no range is given", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {});

		expect(report).toMatchObject({ created_gte: null, created_lt: null });
		expect(
			report.data.find((entry) => entry.account === "PROVIDER_CLEARING")?.debit,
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
			balances.data.find((entry) => entry.account === "PROVIDER_CLEARING")
				?.debit,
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
