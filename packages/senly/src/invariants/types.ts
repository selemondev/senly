import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";

export type InvariantSeverity = "CRITICAL" | "HIGH";

export type ViolationEvidenceValue =
	| string
	| number
	| bigint
	| boolean
	| Date
	| null
	| undefined
	| readonly ViolationEvidenceValue[]
	| { readonly [key: string]: ViolationEvidenceValue };

export type ViolationEvidence = Record<string, ViolationEvidenceValue>;

export interface Violation {
	readonly invariant: string;
	readonly severity: InvariantSeverity;
	readonly detail: string;
	readonly evidence: ViolationEvidence;
}

export interface LedgerLeg {
	readonly entryGroupId: string;
	readonly account: string;
	readonly direction: "DEBIT" | "CREDIT";
	readonly amount: number;
	readonly currency: string;
	readonly sourceType: string;
	readonly sourceId: string;
	readonly provider?: string | null;
	readonly invoiceId?: string | null;
	readonly vatBasis?: "cash" | "accrual" | null;
	readonly balanceMovementType?: string | null;
}

export interface InvoiceRow {
	readonly id: string;
	readonly subtotal: number;
	readonly tax: number;
	readonly discount: number;
	readonly total: number;
	readonly amountPaid: number;
	readonly amountCredited?: number;
	readonly taxCredited?: number;
	readonly amountDue: number;
	readonly status: string;
	readonly currency?: string;
	readonly paymentIntentId?: string | null;
	readonly finalizedAt?: Date | string | number | null;
	readonly vatBasis?: string | null;
	readonly vatBadDebtRelief?: number;
}

export interface InvoiceLineItemRow {
	readonly id: string;
	readonly invoiceId: string;
	readonly currency?: string;
}

export interface CreditNoteRow {
	readonly id: string;
	readonly invoiceId: string;
	readonly currency: string;
	readonly refundId?: string | null;
}

export interface RefundRow {
	readonly id: string;
	readonly paymentIntentId: string;
	readonly currency: string;
	readonly status?: string;
	readonly reason?: string;
	readonly amount?: number;
}

export interface PayoutRow {
	readonly id: string;
	readonly currency: string;
}

export interface SubscriptionRow {
	readonly id: string;
	readonly currency: string;
}

export interface CustomerBalanceTransactionRow {
	readonly id: string;
	readonly customerId?: string;
	readonly currency: string;
	readonly invoiceId?: string | null;
	readonly paymentIntentId?: string | null;
	readonly refundId?: string | null;
	readonly paymentReceiptId?: string | null;
	readonly payoutId?: string | null;
	readonly subscriptionId?: string | null;
}

export interface PaymentAttemptRow {
	readonly id: string;
	readonly paymentIntentId: string;
	readonly status: string;
	readonly receiptId: string | null;
	readonly currency?: string;
}

export interface PaymentReceiptRow {
	readonly id: string;
	readonly paymentIntentId: string | null;
	readonly status: string;
	readonly currency?: string;
	readonly matchedInvoiceId?: string | null;
	readonly settledAmount?: number | null;
	readonly settledCurrency?: string | null;
}

export interface PaymentReceiptAllocationRow {
	readonly receiptId: string;
	readonly paymentIntentId: string;
	readonly attemptId: string | null;
	readonly amount: number;
	readonly currency: string;
}

export interface CorrectionCreditRow {
	readonly refundId: string;
	readonly paymentIntentId: string;
	readonly amount: number;
	readonly currency: string;
}

export interface RevenueRecognitionSliceRow {
	readonly id: string;
	readonly invoiceId: string;
	readonly currency: string;
}

export interface CustomerBalanceRow {
	readonly customerId: string;
	readonly currency: string;
	readonly balance: number;
}

export interface CustomerBalancePosting {
	readonly customerId: string;
	readonly currency: string;
	readonly direction: "DEBIT" | "CREDIT";
	readonly amount: number;
}

export interface PaymentIntentRow {
	readonly id: string;
	readonly status: string;
	readonly amount: number;
	readonly currency?: string;
	readonly invoiceId?: string | null;
	readonly kind?: string | null;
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

export interface Snapshot {
	readonly ledgerLegs?: readonly LedgerLeg[];
	readonly invoices?: readonly InvoiceRow[];
	readonly invoiceLineItems?: readonly InvoiceLineItemRow[];
	readonly creditNotes?: readonly CreditNoteRow[];
	readonly paymentIntents?: readonly PaymentIntentRow[];
	readonly refunds?: readonly RefundRow[];
	readonly payouts?: readonly PayoutRow[];
	readonly subscriptions?: readonly SubscriptionRow[];
	readonly settlements?: readonly SettlementRow[];
	readonly idempotency?: readonly IdempotencyRow[];
	readonly transitions?: readonly StatusTransition[];
	readonly benefitGrants?: readonly BenefitGrantIssue[];
	readonly payoutPortProviders?: ReadonlySet<string> | readonly string[];
	readonly paymentAttempts?: readonly PaymentAttemptRow[];
	readonly paymentReceipts?: readonly PaymentReceiptRow[];
	readonly paymentReceiptAllocations?: readonly PaymentReceiptAllocationRow[];
	readonly correctionCredits?: readonly CorrectionCreditRow[];
	readonly revenueRecognitionSlices?: readonly RevenueRecognitionSliceRow[];
	readonly customerBalances?: readonly CustomerBalanceRow[];
	readonly customerBalancePostings?: readonly CustomerBalancePosting[];
	readonly customerBalanceHolds?: readonly CustomerBalanceRow[];
	readonly customerBalanceTransactions?: readonly CustomerBalanceTransactionRow[];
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
