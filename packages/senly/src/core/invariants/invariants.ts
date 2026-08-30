/**
 * The invariant predicates. Each is a pure function of a {@link Snapshot} returning
 * the list of violations it found (empty = holds). They compose into {@link ALL_INVARIANTS}
 * and are driven by {@link assertInvariants} / {@link checkInvariants}.
 *
 * Design note: a predicate only inspects the snapshot slice it needs; if that slice
 * is absent it returns no violations (nothing to check), so partial snapshots are safe.
 */

import type {
	Invariant,
	LedgerLeg,
	Snapshot,
	StatusTransition,
	Violation,
} from "./types";
import { TERMINAL_STATES } from "./types";

const isNonNegativeInteger = (value: number): boolean =>
	Number.isInteger(value) && value >= 0;

const isPositiveInteger = (value: number): boolean =>
	Number.isInteger(value) && value > 0;

/**
 * I1 — CONSERVATION (double-entry). For every ledger entry group: debits equal
 * credits, all legs share one currency, there are at least two legs, and every leg
 * amount is a positive integer. This is the money-conservation backbone; it must hold
 * over any balanced set, so a group that fails to net to zero is a CRITICAL defect.
 */
export const conservation: Invariant = {
	id: "I1_CONSERVATION",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const violations: Violation[] = [];
		const groups = new Map<string, LedgerLeg[]>();
		for (const leg of legs) {
			const bucket = groups.get(leg.entryGroupId);
			if (bucket) bucket.push(leg);
			else groups.set(leg.entryGroupId, [leg]);
		}
		for (const [entryGroupId, groupLegs] of groups) {
			if (groupLegs.length < 2) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group has fewer than two legs",
					evidence: { entryGroupId, legCount: groupLegs.length },
				});
			}
			const currencies = new Set(groupLegs.map((leg) => leg.currency));
			if (currencies.size > 1) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group mixes currencies",
					evidence: { entryGroupId, currencies: [...currencies] },
				});
			}
			let debitTotal = 0;
			let creditTotal = 0;
			for (const leg of groupLegs) {
				if (!isPositiveInteger(leg.amount)) {
					violations.push({
						invariant: "I1_CONSERVATION",
						severity: "CRITICAL",
						detail: "ledger leg amount is not a positive integer",
						evidence: { entryGroupId, amount: leg.amount },
					});
				}
				if (leg.direction === "DEBIT") debitTotal += leg.amount;
				else creditTotal += leg.amount;
			}
			if (debitTotal !== creditTotal) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group does not balance (debits !== credits)",
					evidence: { entryGroupId, debitTotal, creditTotal },
				});
			}
		}
		return violations;
	},
};

/**
 * I2 — ONE-TO-ONE SETTLEMENT. Each provider event settles at most once (its
 * providerEventId is unique across applied settlements), and no payment intent is
 * settled to a ledger group more than once. A double settlement is money created from
 * nothing — CRITICAL.
 */
export const oneToOneSettlement: Invariant = {
	id: "I2_ONE_TO_ONE_SETTLEMENT",
	severity: "CRITICAL",
	check: (snapshot) => {
		const settlements = snapshot.settlements;
		if (!settlements) return [];
		const violations: Violation[] = [];

		const eventSeen = new Set<string>();
		for (const settlement of settlements) {
			if (eventSeen.has(settlement.providerEventId)) {
				violations.push({
					invariant: "I2_ONE_TO_ONE_SETTLEMENT",
					severity: "CRITICAL",
					detail: "provider event applied more than once",
					evidence: { providerEventId: settlement.providerEventId },
				});
			}
			eventSeen.add(settlement.providerEventId);
		}

		const ledgeredPerIntent = new Map<string, number>();
		for (const settlement of settlements) {
			if (settlement.ledgerEntryGroupId === null) continue;
			const count =
				(ledgeredPerIntent.get(settlement.paymentIntentId) ?? 0) + 1;
			ledgeredPerIntent.set(settlement.paymentIntentId, count);
		}
		for (const [paymentIntentId, count] of ledgeredPerIntent) {
			if (count > 1) {
				violations.push({
					invariant: "I2_ONE_TO_ONE_SETTLEMENT",
					severity: "CRITICAL",
					detail: "payment intent settled to a ledger group more than once",
					evidence: { paymentIntentId, settlementCount: count },
				});
			}
		}
		return violations;
	},
};

/**
 * I3 — TERMINAL MONOTONICITY. Once an object enters a terminal state it never leaves.
 * Evaluated over the ordered transition log: no transition may originate FROM a
 * terminal state, and no transition may occur after the object first reached a
 * terminal state. benefit_grant is exempt (no terminal state by design).
 */
export const terminalMonotonicity: Invariant = {
	id: "I3_TERMINAL_MONOTONICITY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const transitions = snapshot.transitions;
		if (!transitions) return [];
		const violations: Violation[] = [];

		const byObject = new Map<string, StatusTransition[]>();
		for (const transition of transitions) {
			const key = `${transition.objectType}:${transition.objectId}`;
			const bucket = byObject.get(key);
			if (bucket) bucket.push(transition);
			else byObject.set(key, [transition]);
		}

		for (const [key, objectTransitions] of byObject) {
			const ordered = [...objectTransitions].sort((a, b) => a.seq - b.seq);
			const terminals = TERMINAL_STATES[ordered[0]!.objectType];
			let reachedTerminalAtSeq: number | null = null;
			for (const transition of ordered) {
				if (terminals.has(transition.from)) {
					violations.push({
						invariant: "I3_TERMINAL_MONOTONICITY",
						severity: "CRITICAL",
						detail: "transition originates from a terminal state",
						evidence: { object: key, from: transition.from, to: transition.to },
					});
				}
				if (reachedTerminalAtSeq !== null) {
					violations.push({
						invariant: "I3_TERMINAL_MONOTONICITY",
						severity: "CRITICAL",
						detail: "transition occurs after object reached a terminal state",
						evidence: {
							object: key,
							terminalAtSeq: reachedTerminalAtSeq,
							offendingSeq: transition.seq,
							to: transition.to,
						},
					});
				}
				if (terminals.has(transition.to) && reachedTerminalAtSeq === null) {
					reachedTerminalAtSeq = transition.seq;
				}
			}
		}
		return violations;
	},
};

/**
 * I4 — IDEMPOTENCY. A given (scope, key) produces exactly one persisted effect. The
 * write-time rules (same key + different body -> reuse error) are enforced elsewhere;
 * here we assert the durable outcome: no key ever attributed more than one effect.
 */
export const idempotency: Invariant = {
	id: "I4_IDEMPOTENCY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const records = snapshot.idempotency;
		if (!records) return [];
		const violations: Violation[] = [];
		for (const record of records) {
			if (record.effectCount > 1) {
				violations.push({
					invariant: "I4_IDEMPOTENCY",
					severity: "CRITICAL",
					detail: "idempotency key produced more than one effect",
					evidence: {
						scope: record.scope,
						key: record.key,
						effectCount: record.effectCount,
					},
				});
			}
		}
		return violations;
	},
};

/**
 * I5 — INTEGER MONEY ONLY. Every money value in the snapshot is a non-negative
 * integer (KES cents / minor units). A float anywhere in a money path is a defect.
 */
export const integerMoney: Invariant = {
	id: "I5_INTEGER_MONEY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const violations: Violation[] = [];
		const flag = (context: Record<string, unknown>, value: number) => {
			if (!isNonNegativeInteger(value)) {
				violations.push({
					invariant: "I5_INTEGER_MONEY",
					severity: "CRITICAL",
					detail: "money value is not a non-negative integer",
					evidence: { ...context, value },
				});
			}
		};
		for (const leg of snapshot.ledgerLegs ?? []) {
			flag({ kind: "ledger_leg", entryGroupId: leg.entryGroupId }, leg.amount);
		}
		for (const pi of snapshot.paymentIntents ?? []) {
			flag({ kind: "payment_intent", id: pi.id }, pi.amount);
		}
		for (const inv of snapshot.invoices ?? []) {
			flag({ kind: "invoice.subtotal", id: inv.id }, inv.subtotal);
			flag({ kind: "invoice.tax", id: inv.id }, inv.tax);
			flag({ kind: "invoice.discount", id: inv.id }, inv.discount);
			flag({ kind: "invoice.total", id: inv.id }, inv.total);
			flag({ kind: "invoice.amountPaid", id: inv.id }, inv.amountPaid);
			flag({ kind: "invoice.amountDue", id: inv.id }, inv.amountDue);
		}
		return violations;
	},
};

/**
 * I6 — INVOICE ARITHMETIC. For every invoice: total = subtotal + tax - discount,
 * amountDue = total - amountPaid, amountDue >= 0, and amountPaid within [0, total].
 */
export const invoiceArithmetic: Invariant = {
	id: "I6_INVOICE_ARITHMETIC",
	severity: "HIGH",
	check: (snapshot) => {
		const invoices = snapshot.invoices;
		if (!invoices) return [];
		const violations: Violation[] = [];
		for (const inv of invoices) {
			const expectedTotal = inv.subtotal + inv.tax - inv.discount;
			if (inv.total !== expectedTotal) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice total != subtotal + tax - discount",
					evidence: { id: inv.id, total: inv.total, expectedTotal },
				});
			}
			if (inv.amountDue !== inv.total - inv.amountPaid) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice amountDue != total - amountPaid",
					evidence: {
						id: inv.id,
						amountDue: inv.amountDue,
						total: inv.total,
						amountPaid: inv.amountPaid,
					},
				});
			}
			if (inv.amountDue < 0) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice amountDue is negative",
					evidence: { id: inv.id, amountDue: inv.amountDue },
				});
			}
			if (inv.amountPaid < 0 || inv.amountPaid > inv.total) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice amountPaid outside [0, total]",
					evidence: {
						id: inv.id,
						amountPaid: inv.amountPaid,
						total: inv.total,
					},
				});
			}
		}
		return violations;
	},
};

/**
 * I9 — BENEFIT-GRANT NON-DOUBLE-ISSUE. No benefit is GRANTED twice for the same
 * (customer, benefit, source) tuple — the durable outcome the scoped partial-unique +
 * PENDING->GRANTED CAS must guarantee.
 */
export const benefitNonDoubleIssue: Invariant = {
	id: "I9_BENEFIT_NON_DOUBLE_ISSUE",
	severity: "HIGH",
	check: (snapshot) => {
		const grants = snapshot.benefitGrants;
		if (!grants) return [];
		const violations: Violation[] = [];
		const grantedPerTuple = new Map<string, number>();
		for (const grant of grants) {
			if (grant.status !== "GRANTED") continue;
			const key = `${grant.customerId}:${grant.benefitId}:${grant.sourceType}:${grant.sourceId}`;
			const count = (grantedPerTuple.get(key) ?? 0) + 1;
			grantedPerTuple.set(key, count);
		}
		for (const [key, count] of grantedPerTuple) {
			if (count > 1) {
				violations.push({
					invariant: "I9_BENEFIT_NON_DOUBLE_ISSUE",
					severity: "HIGH",
					detail:
						"benefit granted more than once for the same (customer, benefit, source)",
					evidence: { tuple: key, grantCount: count },
				});
			}
		}
		return violations;
	},
};

/**
 * I10 — TAX LIABILITY. VAT_PAYABLE holds tax collected for KRA — a liability of
 * the merchant, never the merchant's revenue (merchant-ledger.md §3b, §4). It may
 * only be DEBITED (reduced) by a refund un-booking its tax or a tax remittance —
 * never by a payment capture / revenue recognition — and its aggregate balance
 * (credits − debits) is never negative. A capture debiting VAT_PAYABLE would be
 * revenue recognition eating the tax liability: a CRITICAL misstatement of both
 * the merchant's revenue and their tax owed.
 */
const VAT_PAYABLE_ACCOUNT = "VAT_PAYABLE";
const ALLOWED_VAT_DEBIT_SOURCE_TYPES: ReadonlySet<string> = new Set([
	"refund",
	"vat_remittance",
]);

export const taxLiability: Invariant = {
	id: "I10_TAX_LIABILITY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const violations: Violation[] = [];
		let credited = 0;
		let debited = 0;
		for (const leg of legs) {
			if (leg.account !== VAT_PAYABLE_ACCOUNT) continue;
			if (leg.direction === "CREDIT") {
				credited += leg.amount;
			} else {
				debited += leg.amount;
				if (!ALLOWED_VAT_DEBIT_SOURCE_TYPES.has(leg.sourceType)) {
					violations.push({
						invariant: "I10_TAX_LIABILITY",
						severity: "CRITICAL",
						detail:
							"VAT_PAYABLE debited by a source that may not reduce tax liability (only a refund or a tax remittance may)",
						evidence: {
							entryGroupId: leg.entryGroupId,
							sourceType: leg.sourceType,
							amount: leg.amount,
						},
					});
				}
			}
		}
		if (credited - debited < 0) {
			violations.push({
				invariant: "I10_TAX_LIABILITY",
				severity: "CRITICAL",
				detail:
					"VAT_PAYABLE balance is negative (more tax un-booked than was collected)",
				evidence: { credited, debited, balance: credited - debited },
			});
		}
		return violations;
	},
};

export const ALL_INVARIANTS: readonly Invariant[] = [
	conservation,
	oneToOneSettlement,
	terminalMonotonicity,
	idempotency,
	integerMoney,
	invoiceArithmetic,
	benefitNonDoubleIssue,
	taxLiability,
];

/** Run every invariant and collect all violations. */
export const checkInvariants = (
	snapshot: Snapshot,
	invariants: readonly Invariant[] = ALL_INVARIANTS,
): Violation[] => invariants.flatMap((invariant) => invariant.check(snapshot));

/** Throw if any invariant is violated. Used as a runtime assertion in tests/jobs. */
export const assertInvariants = (
	snapshot: Snapshot,
	invariants: readonly Invariant[] = ALL_INVARIANTS,
): void => {
	const violations = checkInvariants(snapshot, invariants);
	if (violations.length > 0) {
		const summary = violations
			.map(
				(v) =>
					`  - [${v.severity}] ${v.invariant}: ${v.detail} ${JSON.stringify(v.evidence)}`,
			)
			.join("\n");
		throw new Error(`Invariant violation(s):\n${summary}`);
	}
};
