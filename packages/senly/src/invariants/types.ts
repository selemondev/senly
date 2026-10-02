// Pure projections over plain rows, so checks cannot mutate money; amounts are integer minor units.

export type InvariantSeverity = "CRITICAL" | "HIGH";

export interface Violation {
	readonly invariant: string;
	readonly severity: InvariantSeverity;
	readonly detail: string;
	readonly evidence: Record<string, unknown>;
}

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

/** Projected from provider_event_records joined to the money effect it drove. */
export interface SettlementRow {
	readonly providerEventId: string;
	readonly paymentIntentId: string;
	readonly ledgerEntryGroupId: string | null;
}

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

/** Ordered by `seq` within an object. */
export interface StatusTransition {
	readonly objectType: MonotonicObjectType;
	readonly objectId: string;
	readonly from: string;
	readonly to: string;
	readonly seq: number;
}

export interface BenefitGrantIssue {
	readonly customerId: string;
	readonly benefitId: string;
	readonly sourceType: string;
	readonly sourceId: string;
	readonly status: string;
}

/** Every slice is optional; a missing slice means nothing to check, never a violation. */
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

/** Mirrors the XState machines in @senly/machines. */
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
