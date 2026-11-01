import type { AgentGuidance } from "@senly/errors/types";

import type { ApiErrorType } from "../api/utils/error-type";

export * from "@senly/errors";
export { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
export type { AgentGuidance, ApiErrorType };

export interface ApiErrorEnvelope {
	error: {
		type: ApiErrorType;
		code: string;
		status: number;
		message: string;
		param?: string | undefined;
		location?: string | undefined;
		plugin_id?: string | undefined;
		request_id: string;
		context?: Record<string, unknown> | undefined;
		/** What the app's engineers do next. */
		action?: string | undefined;
		agent?: AgentGuidance | undefined;
		timestamp: number;
	};
}
