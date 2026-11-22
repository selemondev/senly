import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";

export type InvariantSeverity = "CRITICAL" | "HIGH" | "WARNING";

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
	readonly amountCredited?: number;
	readonly amountDue: number;
	readonly status: string;
}

export interface PaymentIntentRow {
	readonly id: string;
	readonly status: string;
	readonly amount: number;
}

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
	| "payout"
	| "checkout_session"
	| "subscription";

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

export type StkSendPhase =
	| "not_sent"
	| "sent_without_prompt"
	| "outcome_unknown"
	| "prompt_stored"
	| "superseded";

export interface PaymentAttemptParityRow {
	readonly id: string;
	readonly status: string;
	readonly provider: string;
	readonly providerReference: string | null;
	readonly heldProviderReference: string | null;
	readonly payerIdentifier: string | null;
	readonly lastError: unknown;
	readonly dunningAttempt: number | null;
	readonly checkedAt: number | null;
	readonly reconciliationRequiredAt: number | null;
}

export interface PaymentIntentAttemptsRow {
	readonly id: string;
	readonly status: string;
	readonly paymentProvider: string;
	readonly phoneNumber: string;
	readonly providerTransactionId: string | null;
	readonly lastError: unknown;
	readonly dunningAttempt: number | null;
	readonly statusCheckedAt: number | null;
	readonly reconciliationRequiredAt: number | null;
	readonly sendPhase: StkSendPhase | null;
	readonly earlierCheckoutRequestIds: readonly string[];
	readonly promptPhoneNumbers: Readonly<Record<string, string>>;
	readonly latestAttemptId: string | null;
	readonly attempts: readonly PaymentAttemptParityRow[];
}

export interface Snapshot {
	readonly ledgerLegs?: readonly LedgerLeg[];
	readonly invoices?: readonly InvoiceRow[];
	readonly paymentIntents?: readonly PaymentIntentRow[];
	readonly settlements?: readonly SettlementRow[];
	readonly idempotency?: readonly IdempotencyRow[];
	readonly transitions?: readonly StatusTransition[];
	readonly benefitGrants?: readonly BenefitGrantIssue[];
	readonly paymentIntentAttempts?: readonly PaymentIntentAttemptsRow[];
}

export interface Invariant {
	readonly id: string;
	readonly severity: InvariantSeverity;
	readonly check: (snapshot: Snapshot) => Violation[];
}

export const TERMINAL_STATES: Readonly<
	Record<MonotonicObjectType, ReadonlySet<string>>
> = {
	payment_intent: new Set(["SUCCEEDED"]),
	invoice: new Set(
		invoiceLifecycle
			.graph()
			.states.filter((state) => state.final)
			.map((state) => state.status),
	),
	refund: new Set(["SUCCEEDED", "CANCELED"]),
	payout: new Set(["SUCCEEDED", "CANCELED"]),
	checkout_session: new Set(["COMPLETE", "EXPIRED"]),
	subscription: new Set(["INCOMPLETE_EXPIRED", "CANCELED"]),
};
