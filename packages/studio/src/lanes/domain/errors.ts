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
	unknown_receipt: 404,
	unknown_payment_method: 404,
	unknown_benefit: 404,
	unknown_benefit_grant: 404,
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
	// The resource changed state under the caller: a conflict, not a bad payload.
	invoice_not_draft: 409,
	invoice_status_changed: 409,
	subscription_status_changed: 409,
	subscription_already_canceled: 409,
	checkout_session_not_open: 409,
	// The first attempt of this create is still running; retrying later returns the session.
	checkout_create_in_progress: 409,
	// A payment has not settled yet, and its result can move the status on.
	payment_in_progress: 409,
	unknown_test_clock: 404,
	test_clock_advancing: 409,
	// Matches the API's own 404 for a turned-off feature.
	test_clocks_disabled: 404,
	// The instance can't be read or written through this connector, so no request change can fix it.
	domain_unavailable: 501,
	invalid_query: 400,
	// Not 400: the same body succeeds on a writable connector.
	read_only: 403,
	invalid_input: 400,
	invoice_has_no_lines: 400,
	proration_credit_not_supported: 400,
	// The SDK cannot address an event to this customer; another customer or an external id fixes it.
	customer_has_no_external_id: 400,
	// The write did not happen and the caller cannot fix it, so it is the connector's fault.
	write_failed: 500,
};

const FALLBACK: Record<"domain_unavailable" | "write_failed", string> = {
	domain_unavailable:
		"the connector could not complete this read against the instance; the driver's message is in the connector's output.",
	write_failed:
		"the connector could not complete this write against the instance; the failure is in the connector's output.",
};

// The limiter's message names the instance's budget; the caller only needs to retry.
const RATE_LIMITED =
	"the instance is rate-limiting studio's writes right now; wait a moment and try again.";

// Checked structurally, not with `instanceof`, because studio's @senly/core may differ from the app's.
const apiStatus = (cause: unknown): number | null => {
	let current: unknown = cause;
	// The SDK nests two levels at most; the bound stops a self-referencing `cause` from looping.
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		// SAFETY: `current` is a non-null object and every member is optional `unknown`, checked before use.
		const candidate = current as { statusCode?: unknown; cause?: unknown };
		if (typeof candidate.statusCode === "number") return candidate.statusCode;
		current = candidate.cause;
	}
	return null;
};

type DriverConstraint = {
	code: string;
	table?: string | undefined;
	column?: string | undefined;
	detail?: string | undefined;
};

// Reads only structured fields, because every message in the chain must stay off the wire.
const driverConstraint = (cause: unknown): DriverConstraint | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < 5; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		// SAFETY: `current` is a non-null object and every member is optional `unknown`, checked before use.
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

// Mirrors core's `createPersistenceApiError`, which runs only in the http router, so an in-process `$api` call rejects with the raw driver error.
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

/** A callable's 4xx sentence passes through unchanged; a 429 or unknown failure gets a fixed sentence and the real one is logged. */
export const toDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "domain_unavailable",
): StudioDomainError => {
	if (cause instanceof StudioDomainError) return cause;

	// Keep the first line only, so hints and stacks stay out of the log.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() ?? "unknown error";

	const status = apiStatus(cause);
	// Not 400, because a 429 is no judgement of the payload.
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

	// Past here the real message never reaches the caller, so log it.
	console.error(`studio domain lane: ${message}`);

	const violation = driverConstraint(cause);
	const refusal = violation === null ? null : constraintMessage(violation);
	if (refusal !== null) {
		return new StudioDomainError("invalid_input", refusal);
	}

	return new StudioDomainError(fallback, FALLBACK[fallback]);
};

// An `ApiError` rides an `EndpointError`'s cause, so the chain is walked.
const apiErrorCode = (cause: unknown): string | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		// SAFETY: `current` is a non-null object and both members are optional `unknown`, checked before use.
		const candidate = current as { errorCode?: unknown; cause?: unknown };
		if (typeof candidate.errorCode === "string") return candidate.errorCode;
		current = candidate.cause;
	}
	return null;
};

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

// Every status verdict means the invoice moved on first, whether the transition was refused or a conditional update lost a race.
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

export const toInvoiceDomainError = (
	cause: unknown,
	overrides: Readonly<Record<string, DomainErrorCode>> = {},
): StudioDomainError =>
	recodeBySdkCode(cause, { ...INVOICE_ERROR_CODES, ...overrides });

/** Status verdicts mean the subscription moved on first; a cancel is final, so it gets its own code. */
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

export const toSubscriptionDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, SUBSCRIPTION_ERROR_CODES);

/** Create's customer and price refusals are the payload's fault, not a missing session. */
export const CHECKOUT_SESSION_ERROR_CODES: Readonly<
	Record<string, DomainErrorCode>
> = {
	CHECKOUT_SESSION_NOT_FOUND: "unknown_checkout_session",
	SESSION_NOT_OPEN: "checkout_session_not_open",
	IDEMPOTENCY_IN_PROGRESS: "checkout_create_in_progress",
	CUSTOMER_NOT_FOUND: "invalid_input",
	PRICE_NOT_FOUND: "invalid_input",
	PRICE_NOT_ACTIVE: "invalid_input",
	PRICE_TYPE_MISMATCH: "invalid_input",
};

export const toCheckoutSessionDomainError = (
	cause: unknown,
): StudioDomainError => recodeBySdkCode(cause, CHECKOUT_SESSION_ERROR_CODES);

/** A missing meter is a 404; an event's unknown customer, event name or property is the payload's fault. */
export const METER_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> = {
	METER_NOT_FOUND: "unknown_meter",
	CUSTOMER_NOT_FOUND: "invalid_input",
	NO_ACTIVE_METER: "invalid_input",
	INVALID_METER_PROPERTY: "invalid_input",
};

/** The usage read passes `domain_unavailable` because it writes nothing. */
export const toMeterDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): StudioDomainError => recodeBySdkCode(cause, METER_ERROR_CODES, fallback);

/** A missing method is a 404; every other refusal is the payload's or the method's state, so it stays `invalid_input`. */
export const PAYMENT_METHOD_ERROR_CODES: Readonly<
	Record<string, DomainErrorCode>
> = {
	PAYMENT_METHOD_NOT_FOUND: "unknown_payment_method",
	CUSTOMER_NOT_FOUND: "invalid_input",
	PAYMENT_METHOD_IN_USE: "invalid_input",
	PAYMENT_METHOD_ALREADY_EXISTS: "invalid_input",
	PAYMENT_METHOD_ALREADY_ATTACHED: "invalid_input",
	PAYMENT_METHOD_ALREADY_DETACHED: "invalid_input",
};

/** Studio's sentence for each refusal; the API's own names the method by id, which the page already shows. */
export const PAYMENT_METHOD_REFUSALS: Readonly<Record<string, string>> = {
	CUSTOMER_NOT_FOUND: "No customer has this id. Pick another customer.",
	PAYMENT_METHOD_IN_USE:
		"An active subscription charges this payment method. Cancel the subscription or change its payment method first.",
	PAYMENT_METHOD_ALREADY_EXISTS:
		"This customer already has a payment method with this phone number.",
	PAYMENT_METHOD_ALREADY_ATTACHED:
		"This payment method is already attached to a customer. Detach it first.",
	PAYMENT_METHOD_ALREADY_DETACHED: "This payment method is already detached.",
};

export const DETACH_BEFORE_DELETE =
	"Detach this payment method before deleting it.";

export const toPaymentMethodDomainError = (
	cause: unknown,
): StudioDomainError => {
	const translated = recodeBySdkCode(cause, PAYMENT_METHOD_ERROR_CODES);
	const sdkCode = apiErrorCode(cause);
	if (sdkCode === null) return translated;
	// Delete refuses an attached method and a charged one under the same code; only the API's sentence tells them apart.
	const sentence =
		sdkCode === "PAYMENT_METHOD_IN_USE" &&
		/must be detached/i.test(translated.message)
			? DETACH_BEFORE_DELETE
			: PAYMENT_METHOD_REFUSALS[sdkCode];
	return sentence === undefined
		? translated
		: new StudioDomainError(translated.code, sentence);
};

/** A missing benefit is a 404; a missing product or attachment is the payload's or a stale page's, so it stays `invalid_input`. */
export const BENEFIT_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> = {
	BENEFIT_NOT_FOUND: "unknown_benefit",
	BENEFIT_SLUG_CONFLICT: "invalid_input",
	BENEFIT_HAS_ACTIVE_GRANTS: "invalid_input",
	BENEFIT_INVALID_PROPERTIES: "invalid_input",
	BENEFIT_TYPE_IMMUTABLE: "invalid_input",
	BENEFIT_SLUG_IMMUTABLE: "invalid_input",
	BENEFIT_ALREADY_ATTACHED: "invalid_input",
	BENEFIT_NOT_ATTACHED: "invalid_input",
	PRODUCT_NOT_FOUND: "invalid_input",
};

/** Studio's sentence for each refusal; the API's own names the benefit and product by id. */
export const BENEFIT_REFUSALS: Readonly<Record<string, string>> = {
	BENEFIT_SLUG_CONFLICT: "Another benefit already uses this slug.",
	BENEFIT_HAS_ACTIVE_GRANTS:
		"Customers still hold this benefit. Deactivate it instead, or wait until their grants are revoked.",
	BENEFIT_INVALID_PROPERTIES:
		"These settings do not fit this type of benefit. Check each field and try again.",
	BENEFIT_TYPE_IMMUTABLE: "A benefit's type cannot change after it is created.",
	BENEFIT_SLUG_IMMUTABLE: "A benefit's slug cannot change after it is created.",
	BENEFIT_ALREADY_ATTACHED: "This product already includes this benefit.",
	BENEFIT_NOT_ATTACHED: "This product no longer includes this benefit.",
	PRODUCT_NOT_FOUND: "No product has this id. Pick another product.",
};

export const toBenefitDomainError = (cause: unknown): StudioDomainError => {
	const translated = recodeBySdkCode(cause, BENEFIT_ERROR_CODES);
	const sdkCode = apiErrorCode(cause);
	const sentence = sdkCode === null ? undefined : BENEFIT_REFUSALS[sdkCode];
	return sentence === undefined
		? translated
		: new StudioDomainError(translated.code, sentence);
};

/** Backwards and outcome refusals stay `invalid_input` with the API's sentence. */
export const TEST_CLOCK_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> =
	{
		TEST_CLOCK_NOT_FOUND: "unknown_test_clock",
		TEST_CLOCK_ADVANCING: "test_clock_advancing",
		TEST_CLOCKS_DISABLED: "test_clocks_disabled",
	};

// The error body carries only `{ code, message }`, so the limit the API puts in `context` rides in the sentence.
const latestAllowedTo = (cause: unknown): number | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		if (
			"errorCode" in current &&
			current.errorCode === "TEST_CLOCK_ADVANCE_TOO_FAR" &&
			"context" in current &&
			typeof current.context === "object" &&
			current.context !== null &&
			"latest_allowed_to" in current.context &&
			typeof current.context.latest_allowed_to === "number"
		) {
			return current.context.latest_allowed_to;
		}
		current = "cause" in current ? current.cause : null;
	}
	return null;
};

export const toTestClockDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): StudioDomainError => {
	const translated = recodeBySdkCode(cause, TEST_CLOCK_ERROR_CODES, fallback);
	const latest = latestAllowedTo(cause);
	return latest === null
		? translated
		: new StudioDomainError(
				translated.code,
				`${translated.message} The latest allowed time is ${new Date(latest * 1000).toISOString()}.`,
			);
};
