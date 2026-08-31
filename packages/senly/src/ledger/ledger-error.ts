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

/**
 * Raised when the sum of DEBIT leg amounts does not equal the sum of CREDIT leg
 * amounts. The double-entry invariant — debits equal credits per
 * entry_group_id — is enforced here, before any row is written.
 */
export class LedgerGroupUnbalancedError extends ApiError {
	constructor(message: string, context?: Record<string, unknown>) {
		super(message, "LEDGER_GROUP_UNBALANCED", 422 as Status, context);
	}
}
