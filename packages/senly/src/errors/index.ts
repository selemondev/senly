import type { AgentGuidance, ErrorContext } from "@senly/errors/types";

import type { ApiErrorType } from "../api/utils/error-type";
import type { ValidationErrorItem } from "../api/utils/validation-errors";

export * from "@senly/errors";
export {
	type PaymentErrorAdapter,
	type PaymentErrorOwner,
	type PaymentErrorRegistry,
	paymentErrorSource,
} from "../payments/provider-errors";
export { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
export type { AgentGuidance, ApiErrorType, ValidationErrorItem };

export interface ApiErrorEnvelope {
	error: {
		type: ApiErrorType;
		code: string;
		status: number;
		message: string;
		param?: string | undefined;
		location?: string | undefined;
		/** Every field that failed validation, in schema order; the top-level `param`, `location` and `message` repeat the first. */
		errors?: ValidationErrorItem[] | undefined;
		plugin_id?: string | undefined;
		request_id: string;
		context?: ErrorContext | undefined;
		/** What the app's engineers do next. */
		action?: string | undefined;
		agent?: AgentGuidance | undefined;
		timestamp: number;
	};
}
