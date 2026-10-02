import { ApiError } from "@senly/errors";

// An ambiguous transport failure must not be marked failed or re-sent, since that can duplicate a prompt or reversal.
export type ProviderInitiationFailure =
	| { kind: "definitive_rejection" }
	| { kind: "ambiguous_transport_failure" };

export const classifyProviderInitiationFailure = (
	cause: unknown,
): ProviderInitiationFailure =>
	cause instanceof ApiError
		? { kind: "definitive_rejection" }
		: { kind: "ambiguous_transport_failure" };

export const PROVIDER_OUTCOME_UNKNOWN_CODE = "PROVIDER_OUTCOME_UNKNOWN";

/** `safe_to_retry: false` tells an operator or agent not to re-issue the operation. */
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
