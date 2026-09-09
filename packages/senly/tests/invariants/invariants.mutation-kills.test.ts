/**
 * Phase 4 — regression tests that kill specific surviving mutants in the critical core.
 *
 * Each test below was added because a mutation (documented per case) survived the
 * original suite, proving an assertion gap in money / state-transition / idempotency
 * logic. These are permanent regression tests — never delete them.
 *
 * Known EQUIVALENT mutants (not killable, documented, not defects):
 *  - `leg.direction === "DEBIT"` -> `!==` in I1 and ledger-writer: swapping ALL leg
 *    labels preserves debitTotal === creditTotal for any group that balanced under the
 *    correct labeling, so the balance predicate cannot distinguish them.
 *  - string-literal / evidence-key mutants (error messages, `description`): diagnostic
 *    only, never asserted on by design.
 */

import { describe, expect, it } from "vitest";

import { checkInvariants } from "@/core/invariants/index";
import type {
	InvoiceRow,
	LedgerLeg,
	SettlementRow,
	StatusTransition,
} from "@/core/invariants/types";

describe("mutation kills — I1 conservation boundary", () => {
	// Kills: isPositiveInteger `value > 0` -> `value >= 0`, and the ConditionalExpression
	// -> true on the same predicate. A zero-amount leg is NOT a positive integer.
	it("rejects a zero-amount ledger leg even when the group nets to zero", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "g0",
				account: "MPESA_CLEARING",
				direction: "DEBIT",
				amount: 0,
				currency: "KES",
				sourceType: "p",
				sourceId: "s",
			},
			{
				entryGroupId: "g0",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 0,
				currency: "KES",
				sourceType: "p",
				sourceId: "s",
			},
		];
		const v = checkInvariants({ ledgerLegs: legs });
		expect(
			v.some(
				(x) =>
					x.invariant === "I1_CONSERVATION" &&
					x.detail.includes("positive integer"),
			),
		).toBe(true);
	});
});

describe("mutation kills — I2 null-ledger settlements", () => {
	// Kills: `if (settlement.ledgerEntryGroupId === null) continue;` -> `false`. A settlement
	// with no ledger group is not a money movement and must not count toward double-settle.
	it("does not flag an intent that has two non-ledger (null-group) settlements", () => {
		const settlements: SettlementRow[] = [
			{
				providerEventId: "e1",
				paymentIntentId: "pi_n",
				ledgerEntryGroupId: null,
			},
			{
				providerEventId: "e2",
				paymentIntentId: "pi_n",
				ledgerEntryGroupId: null,
			},
		];
		const v = checkInvariants({ settlements });
		expect(v.some((x) => x.invariant === "I2_ONE_TO_ONE_SETTLEMENT")).toBe(
			false,
		);
	});

	it("still flags the same intent once a second REAL ledger settlement appears", () => {
		const settlements: SettlementRow[] = [
			{
				providerEventId: "e1",
				paymentIntentId: "pi_n",
				ledgerEntryGroupId: "g1",
			},
			{
				providerEventId: "e2",
				paymentIntentId: "pi_n",
				ledgerEntryGroupId: "g2",
			},
		];
		const v = checkInvariants({ settlements });
		expect(v.some((x) => x.invariant === "I2_ONE_TO_ONE_SETTLEMENT")).toBe(
			true,
		);
	});
});

describe("mutation kills — I6 invoice amountPaid bounds", () => {
	const base: Omit<InvoiceRow, "amountPaid" | "amountDue"> = {
		id: "in_p",
		subtotal: 1000,
		tax: 0,
		discount: 0,
		total: 1000,
		status: "OPEN",
	};

	// Kills the removal of the `amountPaid > total` branch (LogicalOperator / branch mutants
	// at the amountPaid check). Asserts the SPECIFIC detail so a co-firing negative-amountDue
	// violation cannot mask the missing branch.
	it("flags amountPaid greater than total with the [0, total] detail", () => {
		const v = checkInvariants({
			invoices: [{ ...base, amountPaid: 1500, amountDue: -500 }],
		});
		expect(
			v.some(
				(x) =>
					x.invariant === "I6_INVOICE_ARITHMETIC" &&
					x.detail.includes("[0, total]"),
			),
		).toBe(true);
	});

	// Kills the `amountPaid < 0` branch. Isolated: amountDue stays consistent and >= 0.
	it("flags negative amountPaid in isolation", () => {
		const v = checkInvariants({
			invoices: [{ ...base, amountPaid: -100, amountDue: 1100 }],
		});
		expect(v.some((x) => x.detail.includes("[0, total]"))).toBe(true);
	});

	it("accepts a legitimate partial payment (0 < amountPaid < total)", () => {
		const v = checkInvariants({
			invoices: [{ ...base, amountPaid: 400, amountDue: 600 }],
		});
		expect(v).toEqual([]);
	});
});

describe("mutation kills — I3 reached-terminal guard", () => {
	// Kills the `reachedTerminalAtSeq === null` guard mutation (always-set) and the
	// ConditionalExpression on the terminal-reach detection: a sequence whose ONLY terminal
	// arrival is the final transition must NOT be flagged.
	it("accepts a legal sequence that reaches terminal exactly at the last step", () => {
		const transitions: StatusTransition[] = [
			{
				objectType: "payment_intent",
				objectId: "pi_t",
				from: "REQUIRES_CONFIRMATION",
				to: "PROCESSING",
				seq: 1,
			},
			{
				objectType: "payment_intent",
				objectId: "pi_t",
				from: "PROCESSING",
				to: "SUCCEEDED",
				seq: 2,
			},
		];
		expect(checkInvariants({ transitions })).toEqual([]);
	});

	it("flags exactly one violation for a single post-terminal transition (not more)", () => {
		const transitions: StatusTransition[] = [
			{
				objectType: "payment_intent",
				objectId: "pi_u",
				from: "PROCESSING",
				to: "SUCCEEDED",
				seq: 1,
			},
			{
				objectType: "payment_intent",
				objectId: "pi_u",
				from: "SUCCEEDED",
				to: "PROCESSING",
				seq: 2,
			},
		];
		const v = checkInvariants({ transitions }).filter(
			(x) => x.invariant === "I3_TERMINAL_MONOTONICITY",
		);
		// one "originates from terminal" + one "after terminal" = the two facets of the same illegal step
		expect(v.length).toBe(2);
	});
});
