import { TransactionStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import type {
	LocalTransactionView,
	ProviderTransactionView,
} from "@/core/reconciliation";
import {
	DiscrepancyKind,
	isDiscrepancy,
	RepairStrategy,
	reconcile,
} from "@/core/reconciliation";

const providerView = (
	overrides: Partial<ProviderTransactionView> = {},
): ProviderTransactionView => ({
	providerReference: "MPESA123",
	status: TransactionStatus.COMPLETED,
	amount: 1000,
	...overrides,
});

const localView = (
	overrides: Partial<LocalTransactionView> = {},
): LocalTransactionView => ({
	id: "txn_1",
	providerReference: "MPESA123",
	status: TransactionStatus.COMPLETED,
	amount: 1000,
	...overrides,
});

describe("reconcile", () => {
	test("agreeing provider and local state reconciles", () => {
		const result = reconcile({
			provider: providerView(),
			locals: [localView()],
		});
		expect(result.kind).toBe(DiscrepancyKind.RECONCILED);
		expect(result.repair).toBe(RepairStrategy.NONE);
		expect(isDiscrepancy(result)).toBe(false);
	});

	test("provider completed, no local record -> MISSING_LOCAL, auto back-fill", () => {
		const result = reconcile({ provider: providerView(), locals: [] });
		expect(result.kind).toBe(DiscrepancyKind.MISSING_LOCAL);
		expect(result.repair).toBe(RepairStrategy.BACKFILL_FROM_PROVIDER);
		expect(result.autoRepairable).toBe(true);
	});

	test("provider has a non-completed attempt, no local -> reconciled (no money moved)", () => {
		const result = reconcile({
			provider: providerView({ status: TransactionStatus.FAILED }),
			locals: [],
		});
		expect(result.kind).toBe(DiscrepancyKind.RECONCILED);
	});

	test("local COMPLETED, provider has no record -> MISSING_REMOTE quarantined", () => {
		const result = reconcile({ provider: null, locals: [localView()] });
		expect(result.kind).toBe(DiscrepancyKind.MISSING_REMOTE);
		expect(result.repair).toBe(RepairStrategy.QUARANTINE);
		expect(result.autoRepairable).toBe(false);
	});

	test("local pending past stale window -> MISSING_REMOTE, auto re-query", () => {
		const result = reconcile({
			provider: null,
			locals: [
				localView({ status: TransactionStatus.PENDING, ageMs: 10 * 60 * 1000 }),
			],
			staleThresholdMs: 5 * 60 * 1000,
		});
		expect(result.kind).toBe(DiscrepancyKind.MISSING_REMOTE);
		expect(result.repair).toBe(RepairStrategy.REQUERY_STATUS);
		expect(result.autoRepairable).toBe(true);
	});

	test("local pending within stale window -> no action yet", () => {
		const result = reconcile({
			provider: null,
			locals: [localView({ status: TransactionStatus.PENDING, ageMs: 1000 })],
			staleThresholdMs: 5 * 60 * 1000,
		});
		expect(result.kind).toBe(DiscrepancyKind.MISSING_REMOTE);
		expect(result.repair).toBe(RepairStrategy.NONE);
		expect(result.autoRepairable).toBe(false);
	});

	test("amount mismatch is always quarantined, never auto-fixed", () => {
		const result = reconcile({
			provider: providerView({ amount: 1000 }),
			locals: [localView({ amount: 900 })],
		});
		expect(result.kind).toBe(DiscrepancyKind.AMOUNT_MISMATCH);
		expect(result.repair).toBe(RepairStrategy.QUARANTINE);
		expect(result.autoRepairable).toBe(false);
	});

	test("provider COMPLETED, local pending -> STATE_MISMATCH, auto apply", () => {
		const result = reconcile({
			provider: providerView({ status: TransactionStatus.COMPLETED }),
			locals: [localView({ status: TransactionStatus.PENDING })],
		});
		expect(result.kind).toBe(DiscrepancyKind.STATE_MISMATCH);
		expect(result.repair).toBe(RepairStrategy.BACKFILL_FROM_PROVIDER);
		expect(result.autoRepairable).toBe(true);
	});

	test("local COMPLETED, provider FAILED -> STATE_MISMATCH quarantined (money-unsafe)", () => {
		const result = reconcile({
			provider: providerView({ status: TransactionStatus.FAILED }),
			locals: [localView({ status: TransactionStatus.COMPLETED })],
		});
		expect(result.kind).toBe(DiscrepancyKind.STATE_MISMATCH);
		expect(result.repair).toBe(RepairStrategy.QUARANTINE);
		expect(result.autoRepairable).toBe(false);
	});

	test("duplicate local records -> DUPLICATE_LOCAL, manual dedupe", () => {
		const result = reconcile({
			provider: providerView(),
			locals: [localView({ id: "txn_1" }), localView({ id: "txn_2" })],
		});
		expect(result.kind).toBe(DiscrepancyKind.DUPLICATE_LOCAL);
		expect(result.repair).toBe(RepairStrategy.DEDUPE);
		expect(result.autoRepairable).toBe(false);
		expect(result.localIds).toEqual(["txn_1", "txn_2"]);
	});
});
