import { ApiError } from "@senly/errors";
import * as z from "zod";

import { isBreakerRefusal } from "@/core/circuit-breaker";

export type ProviderInitiationFailure =
	| { kind: "definitive_rejection" }
	| { kind: "ambiguous_transport_failure" };

export const DARAJA_INVALID_RESPONSE_CODE = "DARAJA_INVALID_RESPONSE";

export const DARAJA_TOKEN_FETCH_FAILURE_CODE = "[TOKEN_FETCH_FAILURE]";

const DEFINITIVE_SERVER_ERROR_CODES: ReadonlySet<string> = new Set([
	"500.001.1001",
	"500.002.1001",
	"500.003.02",
	"500.003.03",
]);

const SERVER_ERROR_CODE = /^5\d\d(?:\.|$)/;

const RETRY_LATER_STATUS_CODES: ReadonlySet<number> = new Set([401, 409, 429]);

const INVALID_ACCESS_TOKEN_CODE = "invalid_access_token";

const INVALID_CREDENTIALS_CODE = "invalid_credentials";

const SUBSCRIBER_BUSY_CODE = "transaction_in_progress";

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
	return isBreakerRefusal(cause);
};

export const isRequestNotSent = (cause: Error): boolean =>
	failedBeforeSend(cause);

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

export const isFinalProviderRefusal = (cause: unknown): cause is ApiError =>
	cause instanceof ApiError &&
	!failedBeforeSend(cause) &&
	cause.errorCode !== DARAJA_INVALID_RESPONSE_CODE &&
	cause.errorCode !== INVALID_ACCESS_TOKEN_CODE &&
	cause.statusCode >= 400 &&
	cause.statusCode < 500 &&
	(cause.errorCode === INVALID_CREDENTIALS_CODE ||
		!RETRY_LATER_STATUS_CODES.has(cause.statusCode));

export const isSubscriberBusyRefusal = (cause: unknown): cause is ApiError =>
	cause instanceof ApiError &&
	!failedBeforeSend(cause) &&
	cause.errorCode === SUBSCRIBER_BUSY_CODE;

export const outcomeUnknownResolution = {
	action: "reconcile",
	safe_to_retry: false,
	instructions:
		"Do not initiate another operation. Reconcile the existing provider request before retrying.",
} as const;

export const outcomeUnknownMetadata = {
	initiation_outcome: "unknown",
	resolution: outcomeUnknownResolution,
} as const;

const initiationOutcomeSchema = z.object({
	initiation_outcome: z.string().optional().catch(undefined),
});

export const isInitiationOutcomeUnknown = (providerMetadata: unknown) =>
	initiationOutcomeSchema.safeParse(providerMetadata ?? {}).data
		?.initiation_outcome === "unknown";
