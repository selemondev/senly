import { ApiError } from "@senly/errors";
import type { Status } from "better-call";

/**
 * Raised when a ledger group fails a structural precondition — too few legs, a
 * non-positive/non-integer amount, or mixed currencies. Distinct from
 * `LedgerGroupUnbalancedError` so callers can tell a malformed request from a
 * genuine debit/credit imbalance.
 */
export class LedgerGroupInvalidError extends ApiError {
	constructor(message: string, context?: Record<string, unknown>) {
		super(message, "LEDGER_GROUP_INVALID", 422 as Status, context);
	}
}

/** Raised when a group's DEBIT and CREDIT totals differ. */
export class LedgerGroupUnbalancedError extends ApiError {
	constructor(message: string, context?: Record<string, unknown>) {
		super(message, "LEDGER_GROUP_UNBALANCED", 422 as Status, context);
	}
}
