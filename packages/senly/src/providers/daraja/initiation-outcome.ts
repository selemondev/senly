import { ApiError } from "@senly/errors";

/**
 * A `definitive_rejection` (the Daraja client threw `ApiError`) is safe to
 * record as failed. An `ambiguous_transport_failure` means the acknowledgement
 * never arrived: it MUST NOT be marked failed or blindly re-sent, since that can
 * duplicate a customer-facing prompt or reversal.
 */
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

/**
 * The machine-readable reconciliation marker persisted on a resource whose
 * external outcome is unknown. `safe_to_retry: false` tells an operator (or an
 * AI agent) not to re-issue the operation.
 */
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
