/**
 * Invariant spec module — Phase 1 of the Senly correctness hardening program.
 * See ./types.ts for the property definitions and ./invariants.ts for the predicates.
 */

export {
	ALL_INVARIANTS,
	assertInvariants,
	benefitNonDoubleIssue,
	checkInvariants,
	conservation,
	idempotency,
	integerMoney,
	invoiceArithmetic,
	oneToOneSettlement,
	taxLiability,
	terminalMonotonicity,
} from "./invariants";
export type {
	BenefitGrantIssue,
	IdempotencyRow,
	Invariant,
	InvariantSeverity,
	InvoiceRow,
	LedgerLeg,
	MonotonicObjectType,
	PaymentIntentRow,
	SettlementRow,
	Snapshot,
	StatusTransition,
	Violation,
} from "./types";
export { TERMINAL_STATES } from "./types";
