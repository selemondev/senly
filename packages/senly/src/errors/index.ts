export * from "@senly/errors";
export { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";

/** The JSON body of every error response the billing handler sends. */
export interface ApiErrorEnvelope {
	error: {
		type:
			| "api_error"
			| "invalid_request_error"
			| "plugin_error"
			| "server_error";
		code: string;
		status: number;
		message: string;
		/** The input field that failed validation. */
		param?: string | undefined;
		location?: string | undefined;
		plugin_id?: string | undefined;
		request_id?: string | undefined;
		context?: Record<string, unknown> | undefined;
		timestamp: number;
	};
}
