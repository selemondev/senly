import { describe, expect, it } from "vitest";

import { createLedgerFindingMethods } from "@/core/db/adapters/internal/ledger-findings";
import type { Violation } from "@/core/invariants";
import {
	ledgerFindingKey,
	toLedgerFindingInputs,
} from "@/core/ledger/ledger-findings";
import type { DbLedgerFinding } from "@/core/types/db/schema/db";

const overRefund = (paymentIntentId: string, refunded = 1_000): Violation => ({
	invariant: "I12_REFUNDS_WITHIN_CAPTURE",
	severity: "CRITICAL",
	detail: "a payment was refunded more than it captured",
	evidence: { paymentIntentId, refunded, captured: 500 },
});

const clearing: Violation = {
	invariant: "I8_CLEARING_NON_NEGATIVE",
	severity: "CRITICAL",
	detail: "more money left M-PESA clearing than was captured into it",
	evidence: { clearingBalance: -1_000 },
};

const unstable: Violation = {
	invariant: "RECONCILIATION_UNSTABLE",
	severity: "WARNING",
	detail: "totals changed on every re-read; the check did not run",
	evidence: { check: "I9_REFUNDS_POSTED", attempts: 3 },
};

const PAYMENT_A = "11111111-1111-4111-8111-111111111111";
const PAYMENT_B = "22222222-2222-4222-8222-222222222222";

const createStore = () => {
	const rows: DbLedgerFinding[] = [];
	const matches = (
		row: DbLedgerFinding,
		where: { field: string; value: unknown }[],
	) =>
		where.every(
			({ field, value }) =>
				(row as unknown as Record<string, unknown>)[field] === value,
		);
	const ops = {
		create: async (_model: string, data: Record<string, unknown>) => {
			const row = {
				id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
				...data,
			} as unknown as DbLedgerFinding;
			rows.push(row);
			return row;
		},
		findAll: async (
			_model: string,
			where: { field: string; value: unknown }[] = [],
		) => rows.filter((row) => matches(row, where)),
		findMany: async (
			_model: string,
			where: { field: string; value: unknown }[] = [],
		) => rows.filter((row) => matches(row, where)),
		findOne: async (
			_model: string,
			where: { field: string; value: unknown }[],
		) => rows.find((row) => matches(row, where)) ?? null,
		update: async (
			_model: string,
			where: { field: string; value: unknown }[],
			data: Record<string, unknown>,
		) => {
			const row = rows.find((candidate) => matches(candidate, where));
			if (!row) return null;
			Object.assign(row, data);
			return row;
		},
	};
	return {
		rows,
		methods: createLedgerFindingMethods({ ops: ops as never }),
	};
};

const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 12, minute));

describe("ledger finding keys", () => {
	it("stays the same while the numbers in the evidence move", () => {
		expect(ledgerFindingKey(clearing)).toBe(
			ledgerFindingKey({
				...clearing,
				evidence: { clearingBalance: -5_000 },
			}),
		);
		expect(ledgerFindingKey(overRefund(PAYMENT_A, 1_000))).toBe(
			ledgerFindingKey(overRefund(PAYMENT_A, 2_000)),
		);
	});

	it("differs per payment and per invariant", () => {
		expect(ledgerFindingKey(overRefund(PAYMENT_A))).not.toBe(
			ledgerFindingKey(overRefund(PAYMENT_B)),
		);
		expect(ledgerFindingKey(overRefund(PAYMENT_A))).not.toBe(
			ledgerFindingKey(clearing),
		);
	});

	it("differs per currency and keeps the key of a finding with no currency", () => {
		const refundsPosted = (currency: string): Violation => ({
			invariant: "I9_REFUNDS_POSTED",
			severity: "CRITICAL",
			detail: "succeeded refunds and refund postings disagree",
			evidence: { currency, refundedOperational: 1_000, refundedPosted: 0 },
		});

		expect(ledgerFindingKey(refundsPosted("KES"))).not.toBe(
			ledgerFindingKey(refundsPosted("USD")),
		);
		expect(ledgerFindingKey(clearing)).toBe(
			"I8_CLEARING_NON_NEGATIVE:c2ce89b8400ee741d5c92840204ec6a1",
		);
	});

	it("fits the finding_key column", () => {
		expect(ledgerFindingKey(overRefund(PAYMENT_A)).length).toBeLessThanOrEqual(
			128,
		);
	});
});

describe("toLedgerFindingInputs", () => {
	it("drops skipped-check warnings and repeated violations", () => {
		const inputs = toLedgerFindingInputs([
			unstable,
			overRefund(PAYMENT_A),
			overRefund(PAYMENT_A),
			clearing,
		]);
		expect(inputs.map((input) => input.invariant)).toEqual([
			"I12_REFUNDS_WITHIN_CAPTURE",
			"I8_CLEARING_NON_NEGATIVE",
		]);
	});
});

describe("recordLedgerFindings", () => {
	it("reports a finding as detected once, however many runs see it", async () => {
		const { methods, rows } = createStore();
		const inputs = toLedgerFindingInputs([overRefund(PAYMENT_A)]);

		const first = await methods.recordLedgerFindings(inputs, {
			at: at(0),
			unchecked: [],
		});
		const second = await methods.recordLedgerFindings(inputs, {
			at: at(5),
			unchecked: [],
		});

		expect(first.detected).toHaveLength(1);
		expect(first.detected[0]).toMatchObject({
			object: "ledger_finding",
			invariant: "I12_REFUNDS_WITHIN_CAPTURE",
			severity: "CRITICAL",
			evidence: { paymentIntentId: PAYMENT_A, refunded: 1_000, captured: 500 },
		});
		expect(second.detected).toHaveLength(0);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.last_seen_at).toEqual(at(5));
		expect(rows[0]?.detected_at).toEqual(at(0));
	});

	it("refreshes the evidence of an open finding", async () => {
		const { methods, rows } = createStore();
		await methods.recordLedgerFindings(
			toLedgerFindingInputs([overRefund(PAYMENT_A, 1_000)]),
			{ at: at(0), unchecked: [] },
		);
		await methods.recordLedgerFindings(
			toLedgerFindingInputs([overRefund(PAYMENT_A, 2_000)]),
			{ at: at(5), unchecked: [] },
		);
		expect(rows[0]?.evidence).toMatchObject({ refunded: 2_000 });
	});

	it("resolves a finding the next run no longer reports", async () => {
		const { methods, rows } = createStore();
		await methods.recordLedgerFindings(
			toLedgerFindingInputs([overRefund(PAYMENT_A), clearing]),
			{ at: at(0), unchecked: [] },
		);
		const cleared = await methods.recordLedgerFindings(
			toLedgerFindingInputs([clearing]),
			{ at: at(5), unchecked: [] },
		);

		expect(cleared.resolved).toBe(1);
		const listed = await methods.listLedgerFindings(10);
		expect(listed.data.map((finding) => finding.invariant)).toEqual([
			"I8_CLEARING_NON_NEGATIVE",
		]);
		expect(
			rows.find((row) => row.invariant === "I12_REFUNDS_WITHIN_CAPTURE")
				?.resolved_at,
		).toEqual(at(5));
	});

	it("keeps the findings of a check that did not run", async () => {
		const { methods } = createStore();
		const refundMismatch: Violation = {
			invariant: "I9_REFUNDS_POSTED",
			severity: "CRITICAL",
			detail: "succeeded refunds and refund postings disagree",
			evidence: { refundedOperational: 1_000, refundedPosted: 2_000 },
		};
		await methods.recordLedgerFindings(
			toLedgerFindingInputs([refundMismatch]),
			{
				at: at(0),
				unchecked: [],
			},
		);
		const skipped = await methods.recordLedgerFindings([], {
			at: at(5),
			unchecked: ["I9_REFUNDS_POSTED"],
		});

		expect(skipped.resolved).toBe(0);
		expect((await methods.listLedgerFindings(10)).data).toHaveLength(1);
	});

	it("reports a cleared finding that recurs as detected again", async () => {
		const { methods, rows } = createStore();
		const inputs = toLedgerFindingInputs([overRefund(PAYMENT_A)]);
		await methods.recordLedgerFindings(inputs, { at: at(0), unchecked: [] });
		await methods.recordLedgerFindings([], { at: at(5), unchecked: [] });
		const recurred = await methods.recordLedgerFindings(inputs, {
			at: at(10),
			unchecked: [],
		});

		expect(recurred.detected).toHaveLength(1);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.resolved_at).toBeNull();
		expect(rows[0]?.detected_at).toEqual(at(10));
		expect((await methods.listLedgerFindings(10)).data).toHaveLength(1);
	});
});
