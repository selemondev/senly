import { ApiError, type ErrorContext } from "@senly/errors";

export class LedgerGroupInvalidError extends ApiError {
	constructor(message: string, context?: ErrorContext) {
		super(message, "LEDGER_GROUP_INVALID", 422, context);
	}
}

export class LedgerGroupUnbalancedError extends ApiError {
	constructor(message: string, context?: ErrorContext) {
		super(message, "LEDGER_GROUP_UNBALANCED", 422, context);
	}
}
