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

export const DOMAIN_ERROR_STATUS: Record<DomainErrorCode, number> = {
	unknown_customer: 404,
	// A malformed id is not the resource either, so it shares this 404.
	unknown_payment_intent: 404,
	unknown_transaction: 404,
	unknown_event: 404,
	unknown_webhook_endpoint: 404,
	unknown_webhook_delivery: 404,
	unknown_product: 404,
	unknown_price: 404,
	unknown_discount: 404,
	unknown_invoice: 404,
	unknown_invoice_line: 404,
	// The invoice moved on under the caller: a conflict with its current
	// state, not a verdict on the payload.
	invoice_not_draft: 409,
	invoice_status_changed: 409,
	invoice_has_no_lines: 400,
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
 * The limiter's own message names the instance's budget and window; the
 * caller only needs to know to try again.
 */
const RATE_LIMITED =
	"the instance is rate-limiting studio's writes right now; wait a moment and try again.";

/**
 * The http status an SDK callable rejected with, or null when the rejection is
 * not an api failure at all.
 *
 * Unwrapped structurally, not with `instanceof`: studio's `@senly/core` copy is
 * not necessarily the app's. A route's own `ApiError` arrives on an
 * `EndpointError`'s `cause`, so the chain is walked.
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
 * The SQLSTATE sits two or three wrappers down; only the structured fields are
 * read, because every message in the chain is one that must stay off the wire.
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
 * Mirrors `createPersistenceApiError` in `@senly/core`: that translation runs
 * in the http router's `onError`, so an in-process `$api` callable rejects
 * with the raw driver error where the same route answers 409 over http.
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
 * Translate a read or write rejection into a lane error. A callable's 4xx
 * sentence crosses the wire unchanged, since the public API hands it to any
 * caller; a 429 or an unrecognised failure gets `fallback`'s fixed sentence and
 * the real message goes to the connector's output.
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
	// A 429 is no judgement of the payload: answering 400 would tell the form
	// to fix values nothing checked.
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
	// the connector's output instead.
	console.error(`studio domain lane: ${message}`);

	const violation = driverConstraint(cause);
	const refusal = violation === null ? null : constraintMessage(violation);
	if (refusal !== null) {
		return new StudioDomainError("invalid_input", refusal);
	}

	return new StudioDomainError(fallback, FALLBACK[fallback]);
};
