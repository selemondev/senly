import { describe, expect, it } from "vitest";

import {
	decodeInflowReconciliationQuery,
	encodeInflowReconciliationQuery,
	INFLOW_RECONCILIATION_DEFAULT_DAYS,
	inflowReconciliationQuerySchema,
} from "../src/lanes/domain/contract";
import { readInflowReconciliation } from "../src/lanes/domain/read";
import type {
	DomainContext,
	DomainWhere,
	LedgerEntryRow,
	PaymentAttemptRow,
	PaymentReceiptAllocationRow,
	PaymentReceiptRow,
	RefundRow,
} from "../src/lanes/domain/read";

const BASE_USDC =
	"eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

type TableStore = {
	ledger_entries: Array<Partial<LedgerEntryRow>>;
	payment_receipts: Array<Partial<PaymentReceiptRow>>;
	payment_receipt_allocations: Array<Partial<PaymentReceiptAllocationRow>>;
	payment_attempts: Array<Partial<PaymentAttemptRow>>;
	refunds: Array<Partial<RefundRow>>;
};

const matchesWhere = (
	row: TableStore[keyof TableStore][number],
	where: DomainWhere[] | undefined,
): boolean => {
	if (!where) return true;
	const fields = new Map(Object.entries(row));
	return where.every((clause) => {
		const actual = fields.get(clause.field);
		const op = clause.operator ?? "eq";
		if (op === "eq") return actual === clause.value;
		if (op === "ne") return actual !== clause.value;
		if (op === "in") {
			return (
				Array.isArray(clause.value) && clause.value.includes(String(actual))
			);
		}
		if (op === "gt") return String(actual) > String(clause.value);
		if (op === "gte") {
			if (actual instanceof Date && clause.value instanceof Date) {
				return actual.getTime() >= clause.value.getTime();
			}
			return Number(actual) >= Number(clause.value);
		}
		if (op === "lt") {
			if (actual instanceof Date && clause.value instanceof Date) {
				return actual.getTime() < clause.value.getTime();
			}
			return Number(actual) < Number(clause.value);
		}
		return true;
	});
};

const contextWith = (store: TableStore): DomainContext =>
	// SAFETY: readInflowReconciliation only calls paymentRegistry.networkMeta and adapter.findMany on the five tables in TableStore.
	({
		paymentRegistry: {
			networkMeta: (_provider: string, network: string) =>
				network === "base"
					? { name: "Base", explorerTxTemplate: "https://basescan.org/tx/{tx}" }
					: null,
		},
		adapter: {
			findMany: async ({
				model,
				where,
				limit,
			}: {
				model: keyof TableStore;
				where?: DomainWhere[];
				limit?: number;
			}) => {
				const rows = (store[model] ?? [])
					.filter((row) => matchesWhere(row, where))
					.sort((a, b) => String(a.id ?? "").localeCompare(String(b.id ?? "")));
				return limit === undefined ? rows : rows.slice(0, limit);
			},
		},
	}) as never;

describe("inflow reconciliation query contract", () => {
	it("defaults to 30 closed UTC days and round-trips query params", () => {
		expect(inflowReconciliationQuerySchema.parse({})).toEqual({
			days: INFLOW_RECONCILIATION_DEFAULT_DAYS,
		});
		expect(encodeInflowReconciliationQuery({})).toBe("");
		expect(encodeInflowReconciliationQuery({ days: 14 })).toBe("days=14");

		const parsed = decodeInflowReconciliationQuery(
			new URLSearchParams("days=30"),
		);
		expect(parsed.success).toBe(true);
		if (parsed.success) expect(parsed.data).toEqual({ days: 30 });
	});
});

describe("readInflowReconciliation", () => {
	it("computes the last 30 closed UTC days, nets reassign_credit, and surfaces orphan capture entries", async () => {
		const now = new Date("2026-11-27T14:30:00.000Z");
		const closedDay = new Date("2026-11-25T10:00:00.000Z");
		const reassignDay = new Date("2026-11-26T09:00:00.000Z");
		const openDay = new Date("2026-11-27T01:00:00.000Z");

		const ctx = contextWith({
			payment_receipts: [
				{
					id: "rcpt-settled",
					provider: "EVM",
					network: "base",
					asset_id: BASE_USDC,
					asset_amount: "1000000",
					amount: 100,
					currency: "USD",
					status: "SETTLED",
					occurred_at: closedDay,
					settled_at: closedDay,
					settled_amount: 100,
					settled_currency: "USD",
				},
				{
					id: "rcpt-held",
					provider: "EVM",
					network: "base",
					asset_id: BASE_USDC,
					asset_amount: "500000",
					amount: 50,
					currency: "USD",
					status: "HELD",
					occurred_at: closedDay,
					settled_at: null,
					settled_amount: null,
					settled_currency: null,
				},
				{
					id: "rcpt-open",
					provider: "EVM",
					network: "base",
					asset_id: BASE_USDC,
					asset_amount: "2000000",
					amount: 200,
					currency: "USD",
					status: "SETTLED",
					occurred_at: openDay,
					settled_at: openDay,
					settled_amount: 200,
					settled_currency: "USD",
				},
			],
			payment_receipt_allocations: [
				{
					id: "alloc-1",
					receipt_id: "rcpt-settled",
					payment_intent_id: "pi-1",
					amount: 100,
					currency: "USD",
				},
				{
					id: "alloc-2",
					receipt_id: "rcpt-settled",
					payment_intent_id: "pi-2",
					amount: 100,
					currency: "USD",
				},
			],
			payment_attempts: [
				{
					id: "att-orphan",
					payment_intent_id: "pi-orphan",
					network: "base",
					asset_id: BASE_USDC,
				},
			],
			refunds: [
				{
					id: "ref-corr",
					payment_intent_id: "pi-1",
					status: "SUCCEEDED",
					reason: "RESOLUTION_CORRECTION",
				},
			],
			ledger_entries: [
				{
					id: "le-1",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 100,
					currency: "USD",
					source_type: "payment_intent",
					source_id: "pi-1",
					provider: "EVM",
					created_at: closedDay,
				},
				{
					id: "le-corr",
					account: "PROVIDER_CLEARING",
					direction: "CREDIT",
					amount: 100,
					currency: "USD",
					source_type: "refund",
					source_id: "ref-corr",
					provider: "EVM",
					created_at: reassignDay,
				},
				{
					id: "le-2",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 100,
					currency: "USD",
					source_type: "payment_intent",
					source_id: "pi-2",
					provider: "EVM",
					created_at: reassignDay,
				},
				{
					id: "le-orphan-77",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 450,
					currency: "USD",
					source_type: "payment_intent",
					source_id: "pi-orphan",
					provider: "EVM",
					created_at: new Date("2026-11-24T12:00:00.000Z"),
				},
				{
					id: "le-open",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 200,
					currency: "USD",
					source_type: "payment_intent",
					source_id: "pi-open",
					provider: "EVM",
					created_at: openDay,
				},
			],
		});

		const report = await readInflowReconciliation(ctx, { days: 30 }, now);
		expect(report.days).toBe(30);
		expect(report.from).toBe("2026-10-28T00:00:00.000Z");
		expect(report.to).toBe("2026-11-27T00:00:00.000Z");

		expect(
			report.rows.map((row) => ({
				day: row.day,
				networkName: row.networkName,
				settled: row.settled,
				clearingDebits: row.clearingDebits,
				difference: row.difference,
				entryIds: row.entryIds,
				suspenseCount: row.receipts.suspense.count,
			})),
		).toEqual([
			{
				day: "2026-11-26",
				networkName: "Base",
				settled: 0,
				clearingDebits: 0,
				difference: 0,
				entryIds: ["le-2", "le-corr"],
				suspenseCount: 0,
			},
			{
				day: "2026-11-25",
				networkName: "Base",
				settled: 100,
				clearingDebits: 100,
				difference: 0,
				entryIds: ["le-1"],
				suspenseCount: 1,
			},
			{
				day: "2026-11-24",
				networkName: "Base",
				settled: 0,
				clearingDebits: 450,
				difference: -450,
				entryIds: ["le-orphan-77"],
				suspenseCount: 0,
			},
		]);
	});
});
