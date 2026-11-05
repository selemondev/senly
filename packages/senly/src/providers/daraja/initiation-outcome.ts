import { ApiError } from "@senly/errors";
import * as z from "zod";

export type ProviderInitiationFailure =
	| { kind: "definitive_rejection" }
	| { kind: "ambiguous_transport_failure" };

export const DARAJA_INVALID_RESPONSE_CODE = "DARAJA_INVALID_RESPONSE";

const DEFINITIVE_SERVER_ERROR_CODES: ReadonlySet<string> = new Set([
	"500.001.1001",
	"500.003.02",
	"500.003.03",
]);

const SERVER_ERROR_CODE = /^5\d\d(?:\.|$)/;

export const classifyProviderInitiationFailure = (
	cause: unknown,
): ProviderInitiationFailure => {
	if (
		!(cause instanceof ApiError) ||
		cause.errorCode === DARAJA_INVALID_RESPONSE_CODE
	) {
		return { kind: "ambiguous_transport_failure" };
	}
	const providerCode = z.string().safeParse(cause.context?.provider_code);
	const outcomeUnknown = providerCode.success
		? SERVER_ERROR_CODE.test(providerCode.data) &&
			!DEFINITIVE_SERVER_ERROR_CODES.has(providerCode.data)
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
