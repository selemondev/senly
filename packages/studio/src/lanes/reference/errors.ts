/**
 * The reference lane's one error type. Every failure the SPA can act on
 * carries a stable {@link ReferenceErrorCode}; a generator crash is translated
 * here so an internal stack never reaches the wire.
 */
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

/** HTTP status per lane error code. */
export const REFERENCE_ERROR_STATUS: Record<ReferenceErrorCode, number> = {
	invalid_version: 400,
	method_not_allowed: 405,
	// The connector could not reach the instance's context at all: nothing the
	// caller can fix by changing the request.
	no_reference: 501,
	generation_failed: 500,
};

/**
 * Translate a generator rejection into a lane error. `@senly/core/openapi`
 * throws plain `SenlyError`s with no discriminable code, so an unregistered
 * version is caught by this lane's own pre-check (see `createReferenceLane`)
 * and everything reaching here is a genuine generation failure.
 */
export const toReferenceError = (error: unknown): StudioReferenceError => {
	if (error instanceof StudioReferenceError) return error;

	// First line only: an error raised deep in schema resolution carries a
	// stack and hints after it, and none of that belongs on the wire.
	const raw =
		error instanceof Error ? error.message : String(error ?? "unknown error");
	return new StudioReferenceError(
		"generation_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
