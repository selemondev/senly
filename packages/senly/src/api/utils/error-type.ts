import {
	ENVELOPE_ERROR_TYPE,
	type EnvelopeErrorType,
} from "@senly/errors/types";

export type ApiErrorType = EnvelopeErrorType | "plugin_error";

const ENVELOPE_TYPES = new Map<string, ApiErrorType>(
	Object.entries(ENVELOPE_ERROR_TYPE),
);

/** The envelope `type`: the error's own `ERROR_TYPE` when it carries one, else the class of its HTTP status. */
export const apiErrorType = (
	status: number,
	ownType?: unknown,
): ApiErrorType => {
	const own =
		typeof ownType === "string" ? ENVELOPE_TYPES.get(ownType) : undefined;
	if (own) return own;
	if (status === 401) return "authentication_error";
	if (status === 402) return "payment_error";
	if (status === 429) return "rate_limit_error";
	return status < 500 ? "invalid_request_error" : "api_error";
};
