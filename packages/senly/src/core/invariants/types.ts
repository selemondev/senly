/**
 * Invariant spec — shared types (Phase 1 of the correctness hardening program).
 *
 * These are the properties that must hold after ANY sequence of operations. The
 * same predicates run in three places:
 *   1. unit/property/concurrency tests (assert against a crafted or generated snapshot),
 *   2. a periodic reconciliation job (assert against a read-only production snapshot),
 *   3. ad-hoc audits.
 *
 * The module is intentionally pure and dependency-light: it reasons over plain row
 * projections, not the live adapter, so it is trivially testable and cannot itself
 * mutate money. Money is integer minor units — KES cents, Stripe-style
 * (owner-confirmed 2026-07-05); every amount is a non-negative integer and ledger
 * legs are strictly positive. The scale is invisible to these invariants (cents are
 * still non-negative integers); it manifests only at the M-PESA boundary, where
 * core/payments/money-scale converts cents ↔ whole shillings.
 */

export type InvariantSeverity = "CRITICAL" | "HIGH";

export interface Violation {
	readonly invariant: string;
	readonly severity: InvariantSeverity;
	readonly detail: string;
	readonly evidence: Record<string, unknown>;
}

/** A single posted ledger leg (double-entry). */
export interface LedgerLeg {
	readonly entryGroupId: string;
	readonly account: string;
	readonly direction: "DEBIT" | "CREDIT";
	readonly amount: number;
	readonly currency: string;
	readonly sourceType: string;
	readonly sourceId: string;
}

export interface InvoiceRow {
	readonly id: string;
	readonly subtotal: number;
	readonly tax: number;
	readonly discount: number;
	readonly total: number;
	readonly amountPaid: number;
	readonly amountDue: number;
	readonly status: string;
}

export interface PaymentIntentRow {
	readonly id: string;
	readonly status: string;
	readonly amount: number;
}

/**
 * One applied settlement: a distinct provider event applied to exactly one intent,
 * optionally producing one ledger entry group. Projected from provider_event_records
 * joined to the money effect it drove.
 */
export interface SettlementRow {
	readonly providerEventId: string;
	readonly paymentIntentId: string;
	readonly ledgerEntryGroupId: string | null;
}

/** One idempotency record with the count of persisted effects attributed to it. */
export interface IdempotencyRow {
	readonly scope: string;
	readonly key: string;
	readonly requestHash: string;
	readonly effectCount: number;
}

export type MonotonicObjectType =
	| "payment_intent"
	| "invoice"
	| "refund"
	| "checkout_session"
	| "subscription";

/** A single observed status transition, ordered by `seq` within an object. */
export interface StatusTransition {
	readonly objectType: MonotonicObjectType;
	readonly objectId: string;
	readonly from: string;
	readonly to: string;
	readonly seq: number;
}

/** A GRANTED benefit issuance, keyed by its natural dedupe tuple. */
export interface BenefitGrantIssue {
	readonly customerId: string;
	readonly benefitId: string;
	readonly sourceType: string;
	readonly sourceId: string;
	readonly status: string;
}

/**
 * A read-only projection of the system used to evaluate invariants. Every field is
 * optional so a caller (test or reconciliation job) can check only the slice it has
 * loaded; a missing slice is treated as "nothing to check", never a violation.
 */
export interface Snapshot {
	readonly ledgerLegs?: readonly LedgerLeg[];
	readonly invoices?: readonly InvoiceRow[];
	readonly paymentIntents?: readonly PaymentIntentRow[];
	readonly settlements?: readonly SettlementRow[];
	readonly idempotency?: readonly IdempotencyRow[];
	readonly transitions?: readonly StatusTransition[];
	readonly benefitGrants?: readonly BenefitGrantIssue[];
}

export interface Invariant {
	readonly id: string;
	readonly severity: InvariantSeverity;
	readonly check: (snapshot: Snapshot) => Violation[];
}

/** Terminal states per object type (from the XState machines in @senly/machines). */
export const TERMINAL_STATES: Readonly<
	Record<MonotonicObjectType, ReadonlySet<string>>
> = {
	payment_intent: new Set(["SUCCEEDED", "CANCELED"]),
	invoice: new Set(["PAID", "VOID", "UNCOLLECTIBLE"]),
	refund: new Set(["SUCCEEDED", "CANCELED"]),
	checkout_session: new Set(["COMPLETE", "EXPIRED"]),
	subscription: new Set(["INCOMPLETE_EXPIRED", "CANCELED"]),
	// benefit_grant intentionally omitted: it has no terminal state by design
	// (REVOKED -> REGRANT -> PENDING is a legal cycle).
};
