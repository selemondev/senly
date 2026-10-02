// Each case kills a named mutant that survived the original suite.
// Equivalent mutants: flipping leg.direction === "DEBIT" keeps balance; string-literal mutants are never asserted.

import { describe, expect, it } from "vitest";

import { checkInvariants } from "@/core/invariants/index";
import type {
	InvoiceRow,
	LedgerLeg,
	SettlementRow,
	StatusTransition,
} from "@/core/invariants/types";

describe("mutation kills — I1 conservation boundary", () => {
	// Kills isPositiveInteger value > 0 -> value >= 0: a zero-amount leg is not a positive integer.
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
	// Kills dropping the null-group continue: a settlement with no ledger group is not a money movement.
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

	// Kills removal of the amountPaid > total branch; the exact detail stops a co-firing violation masking it.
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
	// Kills the reachedTerminalAtSeq === null guard mutants: reaching terminal only on the last step is legal.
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
