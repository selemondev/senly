export type ReferenceErrorCode =
	| "invalid_version"
	| "invalid_target"
	| "read_only"
	| "method_not_allowed"
	| "no_reference"
	| "proxy_unavailable"
	| "generation_failed";

export class StudioReferenceError extends Error {
	readonly code: ReferenceErrorCode;

	constructor(code: ReferenceErrorCode, message: string) {
		super(message);
		this.name = "StudioReferenceError";
		this.code = code;
	}
}

export const REFERENCE_ERROR_STATUS: Record<ReferenceErrorCode, number> = {
	invalid_version: 400,
	invalid_target: 400,
	read_only: 403,
	method_not_allowed: 405,
	no_reference: 501,
	proxy_unavailable: 501,
	generation_failed: 500,
};

export const toReferenceError = (cause: unknown): StudioReferenceError => {
	if (cause instanceof StudioReferenceError) return cause;

	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	return new StudioReferenceError(
		"generation_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
