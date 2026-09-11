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
};

/**
 * Translate an adapter rejection into a lane error.
 *
 * The internal adapter signals "not found" by throwing plain `Error`s
 * (`"Customer not found"`), so that one message is mapped back to the code the
 * UI acts on. Anything else is a failed read against a booted context — and
 * its message is the driver's, which on a query failure is the whole SELECT
 * statement. Keeping that off the wire is this module's entire job, so the
 * caller gets a fixed sentence and the detail goes to the connector's own
 * output, where the developer running it can see it.
 */
export const toDomainError = (error: unknown): StudioDomainError => {
	if (error instanceof StudioDomainError) return error;

	// First line only: an adapter error carries hints and a stack after it, and
	// none of that belongs in a log line either.
	const raw =
		error instanceof Error ? error.message : String(error ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() ?? "unknown error";

	if (/not found$/i.test(message)) {
		return new StudioDomainError("unknown_customer", message);
	}

	console.error(`studio domain lane: ${message}`);
	return new StudioDomainError(
		"domain_unavailable",
		"the connector could not complete this read against the instance; the driver's message is in the connector's output.",
	);
};
