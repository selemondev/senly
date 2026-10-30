import { ApiError } from "@senly/errors";

export type ProviderInitiationFailure =
	| { kind: "definitive_rejection" }
	| { kind: "ambiguous_transport_failure" };

export const DARAJA_INVALID_RESPONSE_CODE = "DARAJA_INVALID_RESPONSE";

export const classifyProviderInitiationFailure = (
	cause: unknown,
): ProviderInitiationFailure =>
	cause instanceof ApiError && cause.errorCode !== DARAJA_INVALID_RESPONSE_CODE
		? { kind: "definitive_rejection" }
		: { kind: "ambiguous_transport_failure" };

export const PROVIDER_OUTCOME_UNKNOWN_CODE = "PROVIDER_OUTCOME_UNKNOWN";

export const outcomeUnknownResolution = {
	action: "reconcile",
	safe_to_retry: false,
	instructions:
		"Do not initiate another operation. Reconcile the existing provider request before retrying.",
} as const;

export const outcomeUnknownMessage = (cause: unknown): string =>
	cause instanceof Error
		? `Provider acknowledgement not received: ${cause.message}`
		: "Provider acknowledgement not received; the external outcome is unknown.";
