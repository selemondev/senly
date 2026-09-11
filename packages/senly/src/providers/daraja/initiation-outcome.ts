import { ApiError } from "@senly/errors";

/**
 * Provider-initiation outcome classification.
 *
 * A provider call can fail in two fundamentally different ways, and treating
 * them identically corrupts the durable record:
 *
 *  - `definitive_rejection`: the provider responded and refused the operation.
 *    It is safe to record a failure and (where policy allows) to retry, because
 *    Senly knows the operation was not accepted.
 *
 *  - `ambiguous_transport_failure`: the acknowledgement never arrived, so Senly
 *    cannot know whether the provider accepted the operation. It MUST NOT mark
 *    the operation failed and MUST NOT blindly re-send it — that can duplicate
 *    a customer-facing prompt or reversal.
 *
 * The Daraja client signals a definitive rejection by throwing `ApiError`
 * (`DarajaProviderError`). A transport failure (network reset, socket timeout,
 * a circuit-breaker timeout) surfaces as a plain `Error`/`TypeError`, so the
 * `instanceof ApiError` check is the exact boundary the client already draws.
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
