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
	unknown_subscription: 404,
	unknown_checkout_session: 404,
	unknown_meter: 404,
	// The invoice, subscription or checkout session moved on under the caller:
	// a conflict with its current state, not a verdict on the payload.
	invoice_not_draft: 409,
	invoice_status_changed: 409,
	subscription_status_changed: 409,
	subscription_already_canceled: 409,
	checkout_session_not_open: 409,
	// A replay of a create whose first attempt is still running: retrying
	// later answers the session, so it is a conflict, not a bad payload.
	checkout_create_in_progress: 409,
	// A payment has not settled yet, and its result can move the status on.
	payment_in_progress: 409,
	// The connector could not reach the instance's context at all: nothing the
	// caller can fix by changing the request.
	domain_unavailable: 501,
	invalid_query: 400,
	// The connector itself refuses mutations. Not a verdict on the payload,
	// which is why it is not 400: the same body succeeds on a writable one.
	read_only: 403,
	invalid_input: 400,
	invoice_has_no_lines: 400,
	proration_credit_not_supported: 400,
	// The payload names a customer the SDK cannot address an event to; another
	// customer, or an external id on this one, fixes it.
	customer_has_no_external_id: 400,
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

/**
 * The SDK's own error code under a callable rejection, or null. Walked like
 * {@link apiStatus}: the route's `ApiError` rides an `EndpointError`'s cause.
 */
const apiErrorCode = (cause: unknown): string | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		// SAFETY: `current` is a non-null object on this line; both members
		// are optional and `unknown`, and each is checked before it is used.
		const candidate = current as { errorCode?: unknown; cause?: unknown };
		if (typeof candidate.errorCode === "string") return candidate.errorCode;
		current = candidate.cause;
	}
	return null;
};

/**
 * {@link toDomainError}'s sentence, re-coded by the SDK's own error code
 * through `codes`; a code `codes` does not name keeps the shared translation.
 */
const recodeBySdkCode = (
	cause: unknown,
	codes: Readonly<Record<string, DomainErrorCode>>,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): StudioDomainError => {
	const translated = toDomainError(cause, fallback);
	const sdkCode = apiErrorCode(cause);
	const code = sdkCode === null ? undefined : codes[sdkCode];
	return code === undefined
		? translated
		: new StudioDomainError(code, translated.message);
};

/**
 * The lane code each SDK code an invoice or line write answers becomes. The
 * status verdicts all tell the reader one thing, that the invoice moved on
 * before the action arrived, whether the machine refused the transition
 * (400) or the conditional update lost a race (409).
 */
const INVOICE_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> = {
	INVOICE_NOT_FOUND: "unknown_invoice",
	INVOICE_ITEM_NOT_FOUND: "unknown_invoice_line",
	INVOICE_NOT_DRAFT: "invoice_not_draft",
	INVOICE_NO_LINE_ITEMS: "invoice_has_no_lines",
	INVALID_STATUS_TRANSITION: "invoice_status_changed",
	INVOICE_ALREADY_FINALIZED: "invoice_status_changed",
	INVOICE_ALREADY_PAID: "invoice_status_changed",
	INVOICE_ALREADY_VOIDED: "invoice_status_changed",
	INVOICE_ALREADY_UNCOLLECTIBLE: "invoice_status_changed",
	INVOICE_NOT_FINALIZED: "invoice_status_changed",
	// A void while an M-Pesa payment is unsettled; its result can mark the
	// invoice paid.
	PAYMENT_IN_PROGRESS: "payment_in_progress",
	// The price a line named, not the line: the payload's fault.
	PRICE_NOT_FOUND: "invalid_input",
};

/**
 * Translate an invoice or line write's rejection. `overrides` lets one call
 * site read a code differently, such as the item create, which reports a
 * missing invoice as a missing item.
 */
export const toInvoiceDomainError = (
	cause: unknown,
	overrides: Readonly<Record<string, DomainErrorCode>> = {},
): StudioDomainError =>
	recodeBySdkCode(cause, { ...INVOICE_ERROR_CODES, ...overrides });

/**
 * The lane code each SDK code a subscription action answers becomes. The
 * status verdicts all say the subscription moved on before the action
 * arrived, whether the machine refused the transition or the conditional
 * write lost a race. A canceled subscription gets its own code: it is final,
 * so the page has nothing left to offer rather than something to retry.
 */
export const SUBSCRIPTION_ERROR_CODES: Readonly<
	Record<string, DomainErrorCode>
> = {
	SUBSCRIPTION_NOT_FOUND: "unknown_subscription",
	INVALID_STATUS_TRANSITION: "subscription_status_changed",
	SUBSCRIPTION_ALREADY_PAUSED: "subscription_status_changed",
	SUBSCRIPTION_NOT_PAUSED: "subscription_status_changed",
	SUBSCRIPTION_NOT_ACTIVE: "subscription_status_changed",
	SUBSCRIPTION_ALREADY_CANCELED: "subscription_already_canceled",
	PRORATION_CREDIT_NOT_SUPPORTED: "proration_credit_not_supported",
	PAYMENT_IN_PROGRESS: "payment_in_progress",
};

/** Translate a subscription action's rejection into the subscription codes. */
export const toSubscriptionDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, SUBSCRIPTION_ERROR_CODES);

/** Create's customer and price refusals are the payload's fault, not a missing session. */
export const CHECKOUT_SESSION_ERROR_CODES: Readonly<
	Record<string, DomainErrorCode>
> = {
	CHECKOUT_SESSION_NOT_FOUND: "unknown_checkout_session",
	SESSION_NOT_OPEN: "checkout_session_not_open",
	// IdempotencyInProgressError, packages/errors/src/index.ts:88: the same key is still running.
	IDEMPOTENCY_IN_PROGRESS: "checkout_create_in_progress",
	CUSTOMER_NOT_FOUND: "invalid_input",
	PRICE_NOT_FOUND: "invalid_input",
	PRICE_NOT_ACTIVE: "invalid_input",
	PRICE_TYPE_MISMATCH: "invalid_input",
};

/** Translate a checkout session write's rejection into the checkout codes. */
export const toCheckoutSessionDomainError = (
	cause: unknown,
): StudioDomainError => recodeBySdkCode(cause, CHECKOUT_SESSION_ERROR_CODES);

/**
 * A missing meter keeps its own 404. An event's unknown customer, unmatched
 * event name or unusable property is the payload's fault, not a missing
 * meter, so each is a 400.
 */
export const METER_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> = {
	METER_NOT_FOUND: "unknown_meter",
	CUSTOMER_NOT_FOUND: "invalid_input",
	NO_ACTIVE_METER: "invalid_input",
	INVALID_METER_PROPERTY: "invalid_input",
};

/**
 * Translate a meter or usage event call's rejection into the meter codes.
 * The usage read passes `domain_unavailable`: it writes nothing.
 */
export const toMeterDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): StudioDomainError => recodeBySdkCode(cause, METER_ERROR_CODES, fallback);
