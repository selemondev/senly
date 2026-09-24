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
	// Every Phase 3 resource a detail path can miss answers the same 404 —
	// a malformed id is not that resource either, so the two share a status
	// and never a distinction.
	unknown_payment_intent: 404,
	unknown_transaction: 404,
	unknown_event: 404,
	unknown_webhook_endpoint: 404,
	unknown_webhook_delivery: 404,
	unknown_product: 404,
	unknown_price: 404,
	unknown_discount: 404,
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
 * The sentence a rate-limited callable's caller gets.
 *
 * The limiter's own message names the instance's budget and window, which is
 * the connector's business and not the caller's; what the caller needs is the
 * one thing it can act on, which is to try again. The public API answers 429
 * with the same guidance in a `Retry-After` header.
 */
const RATE_LIMITED =
	"the instance is rate-limiting studio's writes right now; wait a moment and try again.";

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
		// SAFETY: `current` is a non-null object on this line; every member
		// below is optional and `unknown`, so the assertion widens nothing and
		// each read is still checked before it is used.
		const candidate = current as { statusCode?: unknown; cause?: unknown };
		if (typeof candidate.statusCode === "number") return candidate.statusCode;
		current = candidate.cause;
	}
	return null;
};

/** The structured half of a `pg` rejection: SQLSTATE and what violated it. */
type DriverConstraint = {
	code: string;
	table?: string | undefined;
	column?: string | undefined;
	detail?: string | undefined;
};

/**
 * The driver error under a callable rejection, or null when none is there.
 *
 * The query builder wraps the driver's error in one whose message is the whole
 * failing INSERT, and the endpoint factory wraps that again, so the SQLSTATE
 * is two or three links down. Only the structured fields are read: the
 * messages at every level are the ones this module exists to keep off the wire.
 */
const driverConstraint = (cause: unknown): DriverConstraint | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < 5; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		// SAFETY: `current` is a non-null object on this line; every member is
		// optional and `unknown`, so each field is re-checked below before it
		// reaches the returned record.
		const candidate = current as {
			code?: unknown;
			table?: unknown;
			column?: unknown;
			detail?: unknown;
			cause?: unknown;
		};
		if (typeof candidate.code === "string") {
			return {
				code: candidate.code,
				table:
					typeof candidate.table === "string" ? candidate.table : undefined,
				column:
					typeof candidate.column === "string" ? candidate.column : undefined,
				detail:
					typeof candidate.detail === "string" ? candidate.detail : undefined,
			};
		}
		current = candidate.cause;
	}
	return null;
};

/**
 * The sentence the public API answers a constraint violation with, rebuilt
 * from the driver's structured fields.
 *
 * This mirrors `createPersistenceApiError` in `@senly/core`'s router
 * (`packages/senly/src/api/index.ts`), and it is here only because the router
 * is what runs it: `onError` is a property of the http router, so an
 * in-process `$api` callable rejects with the untranslated driver error while
 * the very same route answers 409 over http. Without this the studio form
 * would report a duplicate email as a broken connector, which is exactly the
 * disagreement between studio and the api this lane exists to prevent.
 *
 * Nothing derived from a driver *message* is used — only `table`, `column` and
 * the `Key (…)` field name, which are the same values the public API puts in
 * its own body.
 */
const constraintMessage = (violation: DriverConstraint): string | null => {
	const field =
		violation.detail?.match(/Key \(([^)]+)\)=/)?.[1] ?? violation.column;
	const singular = violation.table?.replace(/s$/, "");
	const resource =
		singular === undefined || singular === ""
			? "Resource"
			: singular.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

	if (violation.code === "23505") {
		return field === undefined
			? `${resource} already exists`
			: `${resource} with this ${field.replace(/_/g, " ")} already exists`;
	}
	if (violation.code === "23514") {
		return field === undefined
			? "The request violates a database constraint"
			: `Invalid value for '${field}'`;
	}
	if (violation.code === "23502") {
		return violation.column === undefined
			? "A required field is missing"
			: `Missing required field '${violation.column}'`;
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
 *    404 keeps the code the reads already use. A 429 is the one 4xx that is no
 *    judgement — every callable runs the instance's rate limiter in process,
 *    against a budget shared with the app's own public traffic, and it refuses
 *    before anything reads the body — so it is treated as (4) instead, with
 *    the sentence a rate-limited caller can act on.
 * 2. The internal adapter signals "not found" by throwing a plain `Error`
 *    (`"Customer not found"`), so that one message maps back to the same code.
 * 3. A constraint the database refused is the payload's fault too, and the
 *    public API says so with a sentence built from the driver's structured
 *    fields. The in-process callable does not, because that translation lives
 *    in the http router's `onError`; {@link constraintMessage} is what keeps
 *    the two answers the same.
 * 4. Anything else is a driver or a stack — on a read the whole SELECT, on a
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
	// Folding a 429 in with the judgements would answer 400 "these values are
	// wrong" about a payload nothing judged, under exactly the load where
	// studio and the api must still agree. The write did not happen and no
	// edit to it would have helped, which is what `fallback` already means.
	if (status === 429) {
		console.error(`studio domain lane: ${message}`);
		return new StudioDomainError(fallback, RATE_LIMITED);
	}

	if (status !== null && status >= 400 && status < 500) {
		return new StudioDomainError(
			status === 404 ? "unknown_customer" : "invalid_input",
			message,
		);
	}

	if (/not found$/i.test(message)) {
		return new StudioDomainError("unknown_customer", message);
	}

	// Past this point the real message never reaches the caller, so it goes to
	// the connector's output instead: a developer running studio needs the
	// constraint name and the driver's complaint, the caller must not see them.
	console.error(`studio domain lane: ${message}`);

	const violation = driverConstraint(cause);
	const refusal = violation === null ? null : constraintMessage(violation);
	if (refusal !== null) {
		return new StudioDomainError("invalid_input", refusal);
	}

	return new StudioDomainError(fallback, FALLBACK[fallback]);
};
