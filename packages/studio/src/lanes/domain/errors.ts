import { z } from "zod";

import { TEST_CLOCK_ADVANCING_REASON } from "./contract";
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
	unknown_payment_intent: 404,
	unknown_transaction: 404,
	unknown_receipt: 404,
	unknown_refund: 404,
	refund_outcome_unknown: 409,
	refund_awaiting_approval: 409,
	operator_approval_pending: 409,
	refund_duplicate_reference: 409,
	unknown_provider_callback: 404,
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
	unknown_credit_note: 404,
	credit_note_not_voidable: 409,
	credit_note_amount_exceeded: 409,
	credit_note_refund_unavailable: 409,
	credit_note_refund_not_whole: 400,
	unknown_payout: 404,
	unknown_x402_payment: 404,
	x402_payment_not_keepable: 409,
	payout_already_processing: 409,
	payout_outcome_unknown: 409,
	payout_status_changed: 409,
	payout_recipient_changed: 409,
	payout_recipient_missing: 400,
	payout_amount_not_whole: 400,
	payout_initiator_not_configured: 409,
	payout_balance_insufficient: 409,
	payout_not_authorized: 403,
	payout_amount_above_limit: 400,
	payout_daily_limit_exceeded: 409,
	unknown_subscription: 404,
	unknown_checkout_session: 404,
	unknown_meter: 404,
	invoice_not_draft: 409,
	invoice_status_changed: 409,
	subscription_status_changed: 409,
	subscription_already_canceled: 409,
	proration_credit_not_supported: 400,
	checkout_session_not_open: 409,
	checkout_create_in_progress: 409,
	payment_in_progress: 409,
	payment_method_changed: 409,
	unknown_test_clock: 404,
	test_clock_advancing: 409,
	test_clock_payment_in_progress: 409,
	test_clocks_disabled: 404,
	github_not_configured: 404,
	github_repositories_unavailable: 502,
	customer_state_unavailable: 404,
	domain_unavailable: 501,
	invalid_query: 400,
	read_only: 403,
	invalid_input: 400,
	invalid_time_zone: 400,
	invoice_has_no_lines: 400,
	customer_balance_insufficient: 409,
	balance_write_in_progress: 409,
	balance_write_reused: 409,
	customer_has_balance: 409,
	customer_has_balance_refund: 409,
	receipt_already_applied: 409,
	receipt_unverified: 409,
	receipt_conflicting: 409,
	receipt_not_reviewable: 409,
	receipt_competing_hints: 409,
	receipt_screening_blocked: 409,
	receipt_predates_attempt: 409,
	receipt_not_settled: 409,
	receipt_not_balance_funded: 409,
	receipt_same_customer: 400,
	unknown_payment_attempt: 404,
	payment_attempt_not_applicable: 409,
	customer_has_no_external_id: 400,
	write_failed: 500,
};

const FALLBACK: Record<"domain_unavailable" | "write_failed", string> = {
	domain_unavailable:
		"the connector could not complete this read against the instance; the driver's message is in the connector's output.",
	write_failed:
		"the connector could not complete this write against the instance; the failure is in the connector's output.",
};

const RATE_LIMITED =
	"the instance is rate-limiting studio's writes right now; wait a moment and try again.";

const causeLinkSchema = z.object({ cause: z.unknown().optional() });

const findInCauseChain = <T>(
	cause: unknown,
	maxDepth: number,
	schema: z.ZodType<T>,
): T | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < maxDepth; depth += 1) {
		const matched = schema.safeParse(current);
		if (matched.success) return matched.data;
		const link = causeLinkSchema.safeParse(current);
		if (!link.success) return null;
		current = link.data.cause;
	}
	return null;
};

const apiStatusSchema = z.object({ statusCode: z.number() });

const apiStatus = (cause: unknown): number | null =>
	findInCauseChain(cause, 4, apiStatusSchema)?.statusCode ?? null;

type DriverConstraint = {
	code: string;
	table?: string | undefined;
	column?: string | undefined;
	detail?: string | undefined;
};

const optionalStringSchema = z.string().optional().catch(undefined);

const driverConstraintSchema = z.object({
	code: z.string(),
	table: optionalStringSchema,
	column: optionalStringSchema,
	detail: optionalStringSchema,
});

const driverConstraint = (cause: unknown): DriverConstraint | null =>
	findInCauseChain(cause, 5, driverConstraintSchema);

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

export const toDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "domain_unavailable",
): StudioDomainError => {
	if (cause instanceof StudioDomainError) return cause;

	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() ?? "unknown error";

	const status = apiStatus(cause);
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

	console.error(`studio domain lane: ${message}`);

	const violation = driverConstraint(cause);
	const refusal = violation === null ? null : constraintMessage(violation);
	if (refusal !== null) {
		return new StudioDomainError("invalid_input", refusal);
	}

	return new StudioDomainError(fallback, FALLBACK[fallback]);
};

export interface SdkRefusalMessages {
	readonly [sdkCode: string]: string | undefined;
}

const apiErrorCodeSchema = z.object({ errorCode: z.string() });

const apiErrorCode = (cause: unknown): string | null =>
	findInCauseChain(cause, 4, apiErrorCodeSchema)?.errorCode ?? null;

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

const CUSTOMER_ERROR_CODES = {
	INVALID_TIME_ZONE: "invalid_time_zone",
	CUSTOMER_HAS_BALANCE: "customer_has_balance",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

const heldByBalanceRefundsSchema = z.object({
	errorCode: z.literal("CUSTOMER_HAS_BALANCE"),
	context: z.object({
		balances: z.array(z.unknown()).length(0),
		in_flight_refunds: z.array(z.unknown()),
	}),
});

const heldOnlyByBalanceRefunds = (cause: unknown): boolean => {
	const matched = findInCauseChain(cause, 4, heldByBalanceRefundsSchema);
	return matched !== null && matched.context.in_flight_refunds.length > 0;
};

export const toCustomerDomainError = (cause: unknown): StudioDomainError => {
	const translated = recodeBySdkCode(cause, CUSTOMER_ERROR_CODES);
	return heldOnlyByBalanceRefunds(cause)
		? new StudioDomainError("customer_has_balance_refund", translated.message)
		: translated;
};

const INVOICE_ERROR_CODES = {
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
	PAYMENT_IN_PROGRESS: "payment_in_progress",
	PRICE_NOT_FOUND: "invalid_input",
	PRICE_NOT_ACTIVE: "invalid_input",
	PRODUCT_NOT_ACTIVE: "invalid_input",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toInvoiceDomainError = (
	cause: unknown,
	overrides: Readonly<Record<string, DomainErrorCode>> = {},
): StudioDomainError =>
	recodeBySdkCode(cause, { ...INVOICE_ERROR_CODES, ...overrides });

export const SUBSCRIPTION_ERROR_CODES = {
	SUBSCRIPTION_NOT_FOUND: "unknown_subscription",
	INVALID_STATUS_TRANSITION: "subscription_status_changed",
	SUBSCRIPTION_ALREADY_PAUSED: "subscription_status_changed",
	SUBSCRIPTION_NOT_PAUSED: "subscription_status_changed",
	SUBSCRIPTION_NOT_ACTIVE: "subscription_status_changed",
	SUBSCRIPTION_ALREADY_CANCELED: "subscription_already_canceled",
	PRORATION_CREDIT_NOT_SUPPORTED: "proration_credit_not_supported",
	PAYMENT_IN_PROGRESS: "payment_in_progress",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toSubscriptionDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, SUBSCRIPTION_ERROR_CODES);

export const BALANCE_ERROR_CODES = {
	CUSTOMER_NOT_FOUND: "unknown_customer",
	CUSTOMER_BALANCE_INSUFFICIENT: "customer_balance_insufficient",
	IDEMPOTENCY_IN_PROGRESS: "balance_write_in_progress",
	IDEMPOTENCY_KEY_REUSE: "balance_write_reused",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toBalanceDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, BALANCE_ERROR_CODES);

export const RECEIPT_ERROR_CODES = {
	PAYMENT_RECEIPT_NOT_FOUND: "unknown_receipt",
	PAYMENT_RECEIPT_ALREADY_APPLIED: "receipt_already_applied",
	PAYMENT_RECEIPT_UNVERIFIED: "receipt_unverified",
	PAYMENT_RECEIPT_CONFLICTING: "receipt_conflicting",
	PAYMENT_RECEIPT_NOT_REVIEWABLE: "receipt_not_reviewable",
	PAYMENT_RECEIPT_COMPETING_HINTS: "receipt_competing_hints",
	PAYMENT_RECEIPT_SCREENING_BLOCKED: "receipt_screening_blocked",
	PAYMENT_RECEIPT_PREDATES_ATTEMPT: "receipt_predates_attempt",
	PAYMENT_RECEIPT_NOT_SETTLED: "receipt_not_settled",
	PAYMENT_RECEIPT_NOT_BALANCE_FUNDED: "receipt_not_balance_funded",
	PAYMENT_RECEIPT_SAME_CUSTOMER: "receipt_same_customer",
	PAYMENT_ATTEMPT_NOT_FOUND: "unknown_payment_attempt",
	PAYMENT_ATTEMPT_NOT_APPLICABLE: "payment_attempt_not_applicable",
	CUSTOMER_BALANCE_INSUFFICIENT: "customer_balance_insufficient",
	IDEMPOTENCY_IN_PROGRESS: "balance_write_in_progress",
	IDEMPOTENCY_KEY_REUSE: "balance_write_reused",
	CUSTOMER_NOT_FOUND: "invalid_input",
	INVOICE_NOT_FOUND: "invalid_input",
	INVOICE_CUSTOMER_MISMATCH: "invalid_input",
	INVOICE_NOT_OPEN: "invoice_status_changed",
	INVOICE_PAYMENT_IN_PROGRESS: "payment_in_progress",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toReceiptDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, RECEIPT_ERROR_CODES);

export const CREDIT_NOTE_ERROR_CODES = {
	INVOICE_NOT_FOUND: "unknown_invoice",
	CREDIT_NOTE_NOT_FOUND: "unknown_credit_note",
	CREDIT_NOTE_INVOICE_NOT_CREDITABLE: "invoice_status_changed",
	CREDIT_NOTE_OUTCOME_NOT_ALLOWED: "invoice_status_changed",
	CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE: "credit_note_amount_exceeded",
	CREDIT_NOTE_LINE_NOT_FOUND: "unknown_invoice_line",
	CREDIT_NOTE_REFUND_UNAVAILABLE: "credit_note_refund_unavailable",
	CREDIT_NOTE_NOT_VOIDABLE: "credit_note_not_voidable",
	REFUND_AMOUNT_OFF_STEP: "credit_note_refund_not_whole",
	INVOICE_PAYMENT_IN_PROGRESS: "payment_in_progress",
	PAYMENT_IN_PROGRESS: "payment_in_progress",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toCreditNoteDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, CREDIT_NOTE_ERROR_CODES);

export const PAYOUT_ERROR_CODES = {
	PAYOUT_NOT_FOUND: "unknown_payout",
	PAYOUT_ALREADY_PROCESSING: "payout_already_processing",
	PAYOUT_ALREADY_SUCCEEDED: "payout_status_changed",
	PAYOUT_ALREADY_FAILED: "payout_status_changed",
	PAYOUT_ALREADY_CANCELED: "payout_status_changed",
	PAYOUT_NOT_PROCESSING: "payout_status_changed",
	PAYOUT_RECIPIENT_CHANGED: "payout_recipient_changed",
	PAYOUT_RECIPIENT_MISSING: "payout_recipient_missing",
	PAYOUT_AMOUNT_OFF_STEP: "payout_amount_not_whole",
	PAYMENT_CAPABILITY_UNSUPPORTED: "payout_initiator_not_configured",
	PAYOUT_PROVIDER_BALANCE_INSUFFICIENT: "payout_balance_insufficient",
	PAYOUT_NOT_AUTHORIZED: "payout_not_authorized",
	PAYOUT_AMOUNT_ABOVE_LIMIT: "payout_amount_above_limit",
	PAYOUT_DAILY_LIMIT_EXCEEDED: "payout_daily_limit_exceeded",
	CUSTOMER_BALANCE_INSUFFICIENT: "customer_balance_insufficient",
	CUSTOMER_NOT_FOUND: "unknown_customer",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toPayoutDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, PAYOUT_ERROR_CODES);

const X402_PAYMENT_ERROR_CODES = {
	X402_PAYMENT_NOT_FOUND: "unknown_x402_payment",
	X402_PAYMENT_NOT_UNDELIVERED: "x402_payment_not_keepable",
	X402_PAYMENT_ALREADY_KEPT: "x402_payment_not_keepable",
	X402_PAYMENT_REFUNDED: "x402_payment_not_keepable",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toX402PaymentDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, X402_PAYMENT_ERROR_CODES);

export const CHECKOUT_SESSION_ERROR_CODES = {
	CHECKOUT_SESSION_NOT_FOUND: "unknown_checkout_session",
	SESSION_NOT_OPEN: "checkout_session_not_open",
	IDEMPOTENCY_IN_PROGRESS: "checkout_create_in_progress",
	CUSTOMER_NOT_FOUND: "invalid_input",
	PRICE_NOT_FOUND: "invalid_input",
	PRICE_NOT_ACTIVE: "invalid_input",
	PRODUCT_NOT_ACTIVE: "invalid_input",
	PRICE_TYPE_MISMATCH: "invalid_input",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toCheckoutSessionDomainError = (
	cause: unknown,
): StudioDomainError => recodeBySdkCode(cause, CHECKOUT_SESSION_ERROR_CODES);

export const METER_ERROR_CODES = {
	METER_NOT_FOUND: "unknown_meter",
	CUSTOMER_NOT_FOUND: "invalid_input",
	NO_ACTIVE_METER: "invalid_input",
	INVALID_METER_PROPERTY: "invalid_input",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const toMeterDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): StudioDomainError => recodeBySdkCode(cause, METER_ERROR_CODES, fallback);

export const PAYMENT_METHOD_ERROR_CODES = {
	PAYMENT_METHOD_NOT_FOUND: "unknown_payment_method",
	CUSTOMER_NOT_FOUND: "invalid_input",
	PAYMENT_METHOD_IN_USE: "invalid_input",
	PAYMENT_METHOD_ALREADY_EXISTS: "invalid_input",
	PAYMENT_METHOD_ALREADY_ATTACHED: "invalid_input",
	PAYMENT_METHOD_ALREADY_DETACHED: "invalid_input",
	PAYMENT_METHOD_CHANGED: "payment_method_changed",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const PAYMENT_METHOD_REFUSALS: SdkRefusalMessages = {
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
	const sentence =
		sdkCode === "PAYMENT_METHOD_IN_USE" &&
		/must be detached/i.test(translated.message)
			? DETACH_BEFORE_DELETE
			: PAYMENT_METHOD_REFUSALS[sdkCode];
	return sentence === undefined
		? translated
		: new StudioDomainError(translated.code, sentence);
};

export const BENEFIT_ERROR_CODES = {
	BENEFIT_NOT_FOUND: "unknown_benefit",
	BENEFIT_SLUG_CONFLICT: "invalid_input",
	BENEFIT_HAS_ACTIVE_GRANTS: "invalid_input",
	BENEFIT_INVALID_PROPERTIES: "invalid_input",
	BENEFIT_TYPE_IMMUTABLE: "invalid_input",
	BENEFIT_SLUG_IMMUTABLE: "invalid_input",
	BENEFIT_ALREADY_ATTACHED: "invalid_input",
	BENEFIT_NOT_ATTACHED: "invalid_input",
	PRODUCT_NOT_FOUND: "invalid_input",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

export const BENEFIT_REFUSALS: SdkRefusalMessages = {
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

export const TEST_CLOCK_ERROR_CODES = {
	TEST_CLOCK_NOT_FOUND: "unknown_test_clock",
	TEST_CLOCK_ADVANCING: "test_clock_advancing",
	TEST_CLOCKS_DISABLED: "test_clocks_disabled",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

const testClockAdvanceTooFarSchema = z.object({
	errorCode: z.literal("TEST_CLOCK_ADVANCE_TOO_FAR"),
	context: z.object({
		latest_allowed_to: z.number(),
	}),
});

const latestAllowedTo = (cause: unknown): number | null =>
	findInCauseChain(cause, 4, testClockAdvanceTooFarSchema)?.context
		.latest_allowed_to ?? null;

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

const TEST_CLOCK_DELETE_ERROR_CODES = {
	...TEST_CLOCK_ERROR_CODES,
	PAYMENT_IN_PROGRESS: "test_clock_payment_in_progress",
} as const satisfies Readonly<Record<string, DomainErrorCode>>;

const TEST_CLOCK_DELETE_REFUSALS: SdkRefusalMessages = {
	TEST_CLOCK_ADVANCING: `${TEST_CLOCK_ADVANCING_REASON}. Wait for the advance to finish, then delete the clock.`,
	PAYMENT_IN_PROGRESS:
		"A payment or refund on this clock is still in progress, or an invoice is partly paid. Advance the clock until the payment or refund settles, or pay the invoice, then delete the clock.",
};

export const toTestClockDeleteDomainError = (
	cause: unknown,
): StudioDomainError => {
	const translated = recodeBySdkCode(cause, TEST_CLOCK_DELETE_ERROR_CODES);
	const sdkCode = apiErrorCode(cause);
	const sentence =
		sdkCode === null ? undefined : TEST_CLOCK_DELETE_REFUSALS[sdkCode];
	return sentence === undefined
		? translated
		: new StudioDomainError(translated.code, sentence);
};

const GITHUB_REPOSITORIES_UNAVAILABLE = "GITHUB_REPOSITORIES_UNAVAILABLE";

const githubRefusalSchema = z.union([
	z.object({
		errorCode: z.literal(GITHUB_REPOSITORIES_UNAVAILABLE),
		message: z.string(),
	}),
	z.object({
		code: z.literal(GITHUB_REPOSITORIES_UNAVAILABLE),
		message: z.string(),
	}),
]);

const githubRefusal = (cause: unknown): string | null =>
	findInCauseChain(cause, 4, githubRefusalSchema)?.message ?? null;

export const toGithubRepositoriesDomainError = (
	cause: unknown,
): StudioDomainError => {
	const message = githubRefusal(cause);
	return message === null
		? toDomainError(cause)
		: new StudioDomainError("github_repositories_unavailable", message);
};
