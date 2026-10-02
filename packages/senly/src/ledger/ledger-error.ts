import { ApiError } from "@senly/errors";
import type { Status } from "better-call";

/** Separate from `LedgerGroupUnbalancedError` so callers can tell a malformed group from a real imbalance. */
export class LedgerGroupInvalidError extends ApiError {
	constructor(message: string, context?: Record<string, unknown>) {
		super(message, "LEDGER_GROUP_INVALID", 422 as Status, context);
	}
}

export class LedgerGroupUnbalancedError extends ApiError {
	constructor(message: string, context?: Record<string, unknown>) {
		super(message, "LEDGER_GROUP_UNBALANCED", 422 as Status, context);
	}
}
