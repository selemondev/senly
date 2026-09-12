/**
 * The domain lane's one error type. Every failure the UI can act on carries a
 * stable {@link DomainErrorCode}; an adapter rejection is translated here so a
 * driver stack never reaches the wire.
 */
import type { DomainErrorCode } from "./contract";

export class StudioDomainError extends Error {
	readonly code: DomainErrorCode;

	constructor(code: DomainErrorCode, message: string) {
		super(message);
		this.name = "StudioDomainError";
		this.code = code;
	}
}

/** HTTP status per lane error code. */
export const DOMAIN_ERROR_STATUS: Record<DomainErrorCode, number> = {
	unknown_customer: 404,
	// The connector could not reach the instance's context at all: nothing the
	// caller can fix by changing the request.
	domain_unavailable: 501,
	invalid_query: 400,
	// The connector itself refuses mutations. Not a verdict on the payload,
	// which is why it is not 400: the same body succeeds on a writable one.
	read_only: 403,
	invalid_input: 400,
	// The callable ran and the write did not happen. The caller cannot fix it
	// from here, so it is the connector's fault until proven otherwise.
	write_failed: 500,
};

/**
 * The code `toDomainError` falls back to when nothing recognises the failure,
 * and the sentence each puts on the wire in place of the real one.
 */
const FALLBACK: Record<"domain_unavailable" | "write_failed", string> = {
	domain_unavailable:
		"the connector could not complete this read against the instance; the driver's message is in the connector's output.",
	write_failed:
		"the connector could not complete this write against the instance; the failure is in the connector's output.",
};

/**
 * The http status an SDK callable rejected with, or null when the rejection is
 * not an api failure at all.
 *
 * Two shapes reach here and both are unwrapped structurally rather than with
 * `instanceof`: studio's `@senly/core` copy is not necessarily the app's, and
 * a class-identity comparison across the two silently never matches. A route
 * that threw its own `ApiError` arrives wrapped — the endpoint factory wraps
 * every handler failure in an `EndpointError` and keeps the original on
 * `cause` — while a body better-call refused before the handler arrives as its
 * own `APIError`, unwrapped. So the chain is walked.
 */
const apiStatus = (cause: unknown): number | null => {
	let current: unknown = cause;
	// Two links is all the SDK produces; the bound is here so a self-
	// referencing `cause` cannot spin the connector.
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		const candidate = current as { statusCode?: unknown; cause?: unknown };
		if (typeof candidate.statusCode === "number") return candidate.statusCode;
		current = candidate.cause;
	}
	return null;
};

/**
 * Translate a rejection — from an adapter on a read, or from an SDK callable
 * on a write — into a lane error.
 *
 * Three sources, three treatments:
 *
 * 1. A callable that answered 4xx has made a judgement about THIS request, and
 *    it is a judgement the public API hands to any untrusted caller over http.
 *    So the sentence crosses the wire unchanged: it is the only thing that
 *    tells a form which field to fix, and it leaks nothing the API does not.
 *    404 keeps the code the reads already use.
 * 2. The internal adapter signals "not found" by throwing a plain `Error`
 *    (`"Customer not found"`), so that one message maps back to the same code.
 * 3. Anything else is a driver or a stack — on a read the whole SELECT, on a
 *    write whatever the transaction blew up on. Keeping that off the wire is
 *    this module's entire job: the caller gets `fallback`'s fixed sentence and
 *    the detail goes to the connector's own output, where the developer
 *    running it can see it.
 */
export const toDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "domain_unavailable",
): StudioDomainError => {
	if (cause instanceof StudioDomainError) return cause;

	// First line only: an adapter error carries hints and a stack after it, and
	// none of that belongs in a log line either.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() ?? "unknown error";

	const status = apiStatus(cause);
	if (status !== null && status >= 400 && status < 500) {
		return new StudioDomainError(
			status === 404 ? "unknown_customer" : "invalid_input",
			message,
		);
	}

	if (/not found$/i.test(message)) {
		return new StudioDomainError("unknown_customer", message);
	}

	console.error(`studio domain lane: ${message}`);
	return new StudioDomainError(fallback, FALLBACK[fallback]);
};
