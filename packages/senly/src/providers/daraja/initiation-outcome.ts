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

export const outcomeUnknownResolution = {
	action: "reconcile",
	safe_to_retry: false,
	instructions:
		"Do not initiate another operation. Reconcile the existing provider request before retrying.",
} as const;
