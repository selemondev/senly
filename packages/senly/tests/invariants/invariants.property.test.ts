/**
 * Phase 2 — property-based / model-based invariant tests.
 *
 * Two kinds of property:
 *   (A) PRESERVATION — random *legal* operation sequences (driven by the REAL
 *       @senly/machines transition functions and balanced-by-construction ledger
 *       postings) must never violate an invariant.
 *   (B) SOUNDNESS — a randomly injected violation of a given class must be caught by
 *       exactly that invariant (the invariant is not vacuous).
 *
 * Model-based generation from the real machine means these tests also cross-check that
 * the invariant module's terminal set agrees with the state machine itself.
 */

import {
	canTransitionPaymentIntent,
	transitionPaymentIntent,
} from "@senly/machines";
import { PaymentIntentStatus } from "@senly/shared";
import fc from "fast-check";
import { describe, it } from "vitest";

import { checkInvariants, TERMINAL_STATES } from "@/core/invariants/index";
import type { LedgerLeg, StatusTransition } from "@/core/invariants/types";

const PI_EVENTS = [
	{ type: "CONFIRM" },
	{ type: "CANCEL" },
	{ type: "UPDATE" },
	{ type: "PAYMENT_SUCCEEDED" },
	{ type: "PAYMENT_FAILED" },
	{ type: "REQUIRES_ACTION" },
] as const;

type PiEvent = (typeof PI_EVENTS)[number];

// Drive the real machine through a random event stream, skipping illegal events, and
// record the legal transition log. The log is legal-by-construction.
const driveLegalPaymentIntent = (
	events: readonly PiEvent[],
): StatusTransition[] => {
	let status = PaymentIntentStatus.REQUIRES_CONFIRMATION as PaymentIntentStatus;
	const log: StatusTransition[] = [];
	let seq = 0;
	for (const event of events) {
		if (!canTransitionPaymentIntent(status, event)) continue;
		const next = transitionPaymentIntent(status, event);
		seq += 1;
		log.push({
			objectType: "payment_intent",
			objectId: "pi_model",
			from: status,
			to: next,
			seq,
		});
		status = next;
	}
	return log;
};

describe("property: invariant preservation under legal operation sequences", () => {
	it("A1 — legal payment-intent sequences never violate terminal monotonicity", () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...PI_EVENTS), { maxLength: 40 }),
				(events) => {
					const transitions = driveLegalPaymentIntent(events);
					const violations = checkInvariants({ transitions }).filter(
						(v) => v.invariant === "I3_TERMINAL_MONOTONICITY",
					);
					return violations.length === 0;
				},
			),
			{ numRuns: 500 },
		);
	});

	it("A2 — the machine agrees with the invariant's terminal set (no event escapes a terminal state)", () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...PI_EVENTS), { maxLength: 40 }),
				(events) => {
					let status =
						PaymentIntentStatus.REQUIRES_CONFIRMATION as PaymentIntentStatus;
					const terminals = TERMINAL_STATES.payment_intent;
					for (const event of events) {
						if (terminals.has(status)) {
							// Once terminal, the machine must reject EVERY event.
							if (canTransitionPaymentIntent(status, event)) return false;
							continue;
						}
						if (canTransitionPaymentIntent(status, event)) {
							status = transitionPaymentIntent(status, event);
						}
					}
					return true;
				},
			),
			{ numRuns: 500 },
		);
	});

	it("A3 — balanced-by-construction ledger groups never violate conservation", () => {
		const balancedGroup = fc
			.record({
				id: fc
					.integer({ min: 0, max: 1_000_000_000 })
					.map((n) => n.toString(36)),
				amount: fc.integer({ min: 1, max: 10_000_000 }),
			})
			.map(({ id, amount }): LedgerLeg[] => [
				{
					entryGroupId: `grp_${id}`,
					account: "MPESA_CLEARING",
					direction: "DEBIT",
					amount,
					currency: "KES",
					sourceType: "payment",
					sourceId: `pi_${id}`,
				},
				{
					entryGroupId: `grp_${id}`,
					account: "REVENUE",
					direction: "CREDIT",
					amount,
					currency: "KES",
					sourceType: "payment",
					sourceId: `pi_${id}`,
				},
			]);
		fc.assert(
			fc.property(fc.array(balancedGroup, { maxLength: 50 }), (groups) => {
				const ledgerLegs = groups.flat();
				const violations = checkInvariants({ ledgerLegs }).filter(
					(v) =>
						v.invariant === "I1_CONSERVATION" ||
						v.invariant === "I5_INTEGER_MONEY",
				);
				return violations.length === 0;
			}),
			{ numRuns: 500 },
		);
	});
});

describe("property: invariant soundness (injected violations are caught)", () => {
	it("B1 — any unbalanced ledger group is caught by I1", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 1_000_000 }),
				fc.integer({ min: 1, max: 1_000_000 }),
				(debit, credit) => {
					fc.pre(debit !== credit);
					const ledgerLegs: LedgerLeg[] = [
						{
							entryGroupId: "g",
							account: "MPESA_CLEARING",
							direction: "DEBIT",
							amount: debit,
							currency: "KES",
							sourceType: "p",
							sourceId: "s",
						},
						{
							entryGroupId: "g",
							account: "REVENUE",
							direction: "CREDIT",
							amount: credit,
							currency: "KES",
							sourceType: "p",
							sourceId: "s",
						},
					];
					return checkInvariants({ ledgerLegs }).some(
						(v) => v.invariant === "I1_CONSERVATION",
					);
				},
			),
			{ numRuns: 300 },
		);
	});

	it("B2 — any transition out of a terminal state is caught by I3", () => {
		const terminal = fc.constantFrom(...TERMINAL_STATES.payment_intent);
		const anyState = fc.constantFrom(
			"REQUIRES_CONFIRMATION",
			"PROCESSING",
			"REQUIRES_ACTION",
			"SUCCEEDED",
			"FAILED",
			"CANCELED",
		);
		fc.assert(
			fc.property(terminal, anyState, (from, to) => {
				const transitions: StatusTransition[] = [
					{ objectType: "payment_intent", objectId: "pi", from, to, seq: 1 },
				];
				return checkInvariants({ transitions }).some(
					(v) => v.invariant === "I3_TERMINAL_MONOTONICITY",
				);
			}),
			{ numRuns: 200 },
		);
	});

	it("B3 — any non-integer money value is caught by I5", () => {
		fc.assert(
			fc.property(
				fc.double({
					min: 0.0001,
					max: 1_000_000,
					noInteger: true,
					noNaN: true,
				}),
				(amount) => {
					return checkInvariants({
						paymentIntents: [{ id: "pi", status: "PROCESSING", amount }],
					}).some((v) => v.invariant === "I5_INTEGER_MONEY");
				},
			),
			{ numRuns: 300 },
		);
	});

	it("B4 — any invoice whose total != subtotal + tax - discount is caught by I6", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1_000_000 }),
				fc.integer({ min: 0, max: 1_000_000 }),
				fc.integer({ min: 0, max: 1_000_000 }),
				fc.integer({ min: -1000, max: 1000 }),
				(subtotal, tax, discount, drift) => {
					fc.pre(drift !== 0);
					const total = subtotal + tax - discount + drift;
					return checkInvariants({
						invoices: [
							{
								id: "in",
								subtotal,
								tax,
								discount,
								total,
								amountPaid: 0,
								amountDue: total,
								status: "OPEN",
							},
						],
					}).some((v) => v.invariant === "I6_INVOICE_ARITHMETIC");
				},
			),
			{ numRuns: 300 },
		);
	});
});
