import { describe, expect, it } from "vitest";

import { buildLedgerBalances } from "@/core/ledger/balances";
import { buildRevenueReport } from "@/core/reports/build";
import { ledgerBalanceRequestSchema } from "@/core/schemas";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

type Row = {
	id: string;
	account: string;
	direction: string;
	amount: number;
	currency: string;
	source_type: string;
	source_id: string;
	created_at: Date;
};

let seq = 0;
const row = (
	account: string,
	direction: string,
	amount: number,
	at: string,
	currency = "KES",
): Row => {
	seq += 1;
	return {
		id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
		account,
		direction,
		amount,
		currency,
		source_type: "payment_intent",
		source_id: `pi-${seq}`,
		created_at: new Date(at),
	};
};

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

const matchesWhere = (entry: Row, where: Where[] | undefined): boolean => {
	const fields = new Map<string, unknown>(Object.entries(entry));
	return (where ?? []).every((clause) => {
		const actual = fields.get(clause.field);
		if (clause.operator === "gte" || clause.operator === "lt") {
			if (!(actual instanceof Date) || !(clause.value instanceof Date)) {
				return false;
			}
			return clause.operator === "gte"
				? actual >= clause.value
				: actual < clause.value;
		}
		if (clause.operator === "gt") {
			return String(actual) > String(clause.value);
		}
		return actual === clause.value;
	});
};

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
		if (!matchesWhere(entry, input.where)) continue;
		const fields = new Map<string, unknown>(Object.entries(entry));
		const key = String(fields.get(input.groupBy));
		totals.set(key, (totals.get(key) ?? 0) + add(entry));
	}
	return totals;
};

const adapterOver = (entries: Row[]) =>
	partialFake<DBAdapter>({
		findMany: async (input) => {
			if (input.model !== "ledger_entries") return [];
			const matched = entries
				.filter((entry) => matchesWhere(entry, input.where))
				.sort((a, b) => a.id.localeCompare(b.id))
				.slice(0, input.limit);
			// SAFETY: buildRevenueReport reads only the ledger entry fields populated on Row.
			return matched as never;
		},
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
	it("returns debit, credit and net per account and currency in the range", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), JANUARY);

		expect(report).toMatchObject({
			object: "ledger_balance_report",
			...JANUARY,
		});
		expect(report).not.toHaveProperty("currency");
		const vatKes = report.data.find(
			(entry) => entry.account === "VAT_PAYABLE" && entry.currency === "KES",
		);
		expect(vatKes).toEqual({
			account: "VAT_PAYABLE",
			currency: "KES",
			debit: 6_897,
			credit: 20_690,
			net: 13_793,
		});
		const clearingKes = report.data.find(
			(entry) =>
				entry.account === "PROVIDER_CLEARING" && entry.currency === "KES",
		);
		expect(clearingKes).toEqual({
			account: "PROVIDER_CLEARING",
			currency: "KES",
			debit: 150_000,
			credit: 50_000,
			net: -100_000,
		});
		const clearingUsd = report.data.find(
			(entry) =>
				entry.account === "PROVIDER_CLEARING" && entry.currency === "USD",
		);
		expect(clearingUsd).toEqual({
			account: "PROVIDER_CLEARING",
			currency: "USD",
			debit: 9_999,
			credit: 0,
			net: -9_999,
		});
	});

	it("lists all twelve accounts per currency sorted by currency", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), JANUARY);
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

		expect(report.data).toHaveLength(24);
		expect(
			report.data
				.filter((entry) => entry.currency === "KES")
				.map((entry) => entry.account),
		).toEqual(expectedAccounts);
		expect(
			report.data
				.filter((entry) => entry.currency === "USD")
				.map((entry) => entry.account),
		).toEqual(expectedAccounts);
	});

	it("returns empty data when the range has no entries and no currency filter is given", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {
			created_gte: unix("2025-01-01T00:00:00Z"),
			created_lt: unix("2025-02-01T00:00:00Z"),
		});

		expect(report.data).toEqual([]);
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

	it("sums every entry per currency when no range is given", async () => {
		const report = await buildLedgerBalances(adapterOver(rows), {});

		expect(report).toMatchObject({ created_gte: null, created_lt: null });
		expect(
			report.data.find(
				(entry) =>
					entry.account === "PROVIDER_CLEARING" && entry.currency === "KES",
			)?.debit,
		).toBe(220_000);
		expect(
			report.data.find(
				(entry) =>
					entry.account === "PROVIDER_CLEARING" && entry.currency === "USD",
			)?.debit,
		).toBe(9_999);
	});

	it("matches payments_collected of the revenue report for every currency in the same range", async () => {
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

		expect(revenue.data).toHaveLength(2);
		for (const currency of ["KES", "USD"]) {
			expect(
				balances.data.find(
					(entry) =>
						entry.account === "PROVIDER_CLEARING" &&
						entry.currency === currency,
				)?.debit,
			).toBe(
				revenue.data.find((row) => row.currency === currency)
					?.payments_collected,
			);
		}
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
