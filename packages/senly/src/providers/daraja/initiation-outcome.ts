import { ApiError } from "@senly/errors";

export type ProviderInitiationFailure =
	| { kind: "definitive_rejection" }
	| { kind: "ambiguous_transport_failure" };

export const DARAJA_INVALID_RESPONSE_CODE = "DARAJA_INVALID_RESPONSE";

export const DARAJA_TOKEN_FETCH_FAILURE_CODE = "[TOKEN_FETCH_FAILURE]";

const DEFINITIVE_SERVER_ERROR_CODES: ReadonlySet<string> = new Set([
	"500.001.1001",
	"500.003.02",
	"500.003.03",
]);

const BREAKER_REFUSED_CODES: ReadonlySet<string> = new Set([
	"EOPENBREAKER",
	"ESEMLOCKED",
]);

const SERVER_ERROR_CODE = /^5\d\d(?:\.|$)/;

const unsentFailures = new WeakSet<object>();

export const markRequestNotSent = (cause: unknown): void => {
	if (typeof cause === "object" && cause !== null) {
		unsentFailures.add(cause);
	}
};

const failedBeforeSend = (cause: unknown): boolean => {
	if (typeof cause !== "object" || cause === null) return false;
	if (unsentFailures.has(cause)) return true;
	if (cause instanceof ApiError) {
		return cause.errorCode === DARAJA_TOKEN_FETCH_FAILURE_CODE;
	}
	return (
		"code" in cause &&
		typeof cause.code === "string" &&
		BREAKER_REFUSED_CODES.has(cause.code)
	);
};

export const classifyProviderInitiationFailure = (
	cause: unknown,
): ProviderInitiationFailure => {
	if (failedBeforeSend(cause)) {
		return { kind: "definitive_rejection" };
	}
	if (
		!(cause instanceof ApiError) ||
		cause.errorCode === DARAJA_INVALID_RESPONSE_CODE
	) {
		return { kind: "ambiguous_transport_failure" };
	}
	const providerCode = cause.context?.provider_code;
	const outcomeUnknown =
		typeof providerCode === "string"
			? SERVER_ERROR_CODE.test(providerCode) &&
				!DEFINITIVE_SERVER_ERROR_CODES.has(providerCode)
			: cause.statusCode >= 500;
	return outcomeUnknown
		? { kind: "ambiguous_transport_failure" }
		: { kind: "definitive_rejection" };
};

export const outcomeUnknownResolution = {
	action: "reconcile",
	safe_to_retry: false,
	instructions:
		"Do not initiate another operation. Reconcile the existing provider request before retrying.",
} as const;
