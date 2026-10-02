export type ReferenceErrorCode =
	| "invalid_version"
	| "method_not_allowed"
	| "no_reference"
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
	method_not_allowed: 405,
	// The instance's context never booted, so no request change can fix it.
	no_reference: 501,
	generation_failed: 500,
};

/** Core throws plain errors with no code, so bad versions are rejected earlier and anything here is a generation failure. */
export const toReferenceError = (cause: unknown): StudioReferenceError => {
	if (cause instanceof StudioReferenceError) return cause;

	// Keep the first line only, so stacks and hints stay off the wire.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	return new StudioReferenceError(
		"generation_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
