import type { Status } from "better-call";
import type { Primitive } from "zod/v3";

import { API_ERROR_GUIDANCE } from "./api-error-agent";
import { ERROR_REGISTRY } from "./constants";
import { getProviderAdapter } from "./providers/utils";
import { GENERIC_CUSTOMER_PAYMENT_MESSAGE } from "./shared";
import { ENVELOPE_ERROR_TYPE } from "./types";
import type {
	ErrorGuidance,
	CanonicalDarajaErrorCode,
	DrizzleAdapterErrorCode,
	ErrorDefinition,
	ErrorResponse,
	IndexableRegistry,
	PaymentError,
	PersistenceErrorRequestContext,
	ProviderErrorCode,
	ProviderId,
	ValidationErrorCode,
} from "./types";
import { initializeError, normalizeProviderErrorCode } from "./utils";

const registryFor = (provider: ProviderId): IndexableRegistry =>
	ERROR_REGISTRY[provider];

const definitionFor = (
	provider: ProviderId,
	code: string | null,
): ErrorDefinition | undefined => {
	const registry = registryFor(provider);
	return code !== null && Object.hasOwn(registry, code)
		? registry[code]
		: undefined;
};

export const createProviderError = (
	provider: ProviderId,
	providerResultCode: ProviderErrorCode,
): ErrorResponse => {
	const canonicalCode =
		getProviderAdapter(provider).mapErrorCode(providerResultCode);
	const errorDefinition =
		definitionFor(provider, canonicalCode) ??
		registryFor(provider).unknown_error;

	return {
		error: {
			provider,
			// SAFETY: every registry statusCode is a literal HTTP status that better-call's Status union lists.
			statusCode: errorDefinition.statusCode as Status,
			code: errorDefinition.code,
			type: errorDefinition.type,
			message: errorDefinition.message,
			action: errorDefinition.action,
			agent: errorDefinition.agent,
			url: errorDefinition.url,
			provider_code: normalizeProviderErrorCode(providerResultCode),
		},
	};
};

/** The registry's error for a Senly payment error code, stamped with `at`. */
export const paymentErrorFor = (
	code: CanonicalDarajaErrorCode,
	at: Date,
	providerCode: ProviderErrorCode | null = null,
	provider: ProviderId = "DARAJA",
): PaymentError => {
	const definition =
		definitionFor(provider, code) ?? registryFor(provider).unknown_error;
	return {
		type: ENVELOPE_ERROR_TYPE[definition.type],
		code: definition.code,
		message: definition.message,
		action: definition.action,
		agent: definition.agent,
		url: definition.url,
		provider_code:
			providerCode === null ? null : normalizeProviderErrorCode(providerCode),
		timestamp: at.toISOString(),
	};
};

/** The registry's error for a raw provider result code; unmapped codes become `unknown_error`. */
export const createPaymentError = (
	provider: ProviderId,
	providerCode: ProviderErrorCode,
	at: Date,
): PaymentError =>
	paymentErrorFor(
		getProviderAdapter(provider).mapErrorCode(providerCode),
		at,
		providerCode,
		provider,
	);

/** The registry's error for a raw reversal result code; unmapped codes become `unknown_error`. */
export const createRefundError = (
	provider: ProviderId,
	providerCode: ProviderErrorCode,
	at: Date,
): PaymentError =>
	paymentErrorFor(
		getProviderAdapter(provider).mapReversalErrorCode(providerCode),
		at,
		providerCode,
		provider,
	);

/** The registry's error for a raw B2C result code; unmapped codes become `unknown_error`. */
export const createPayoutError = (
	provider: ProviderId,
	providerCode: ProviderErrorCode,
	at: Date,
): PaymentError =>
	paymentErrorFor(
		getProviderAdapter(provider).mapPayoutErrorCode(providerCode),
		at,
		providerCode,
		provider,
	);

/** The registry's error for a raw Account Balance result code; unmapped codes become `unknown_error`. */
export const createAccountBalanceError = (
	provider: ProviderId,
	providerCode: ProviderErrorCode,
	at: Date,
): PaymentError =>
	paymentErrorFor(
		getProviderAdapter(provider).mapAccountBalanceErrorCode(providerCode),
		at,
		providerCode,
		provider,
	);

/** The buyer-facing sentence for a payment error code, or a generic sentence for anything unmapped. */
export const customerPaymentMessage = (
	code: string | null,
	provider: ProviderId = "DARAJA",
): string =>
	definitionFor(provider, code)?.customerMessage ??
	GENERIC_CUSTOMER_PAYMENT_MESSAGE;

/** The action and agent block for a registry or HTTP API error code, or `undefined` when the code has none. */
export const guidanceForErrorCode = (
	code: string,
	provider: ProviderId = "DARAJA",
): ErrorGuidance | undefined => {
	const definition = definitionFor(provider, code);
	if (definition) return { action: definition.action, agent: definition.agent };
	return Object.hasOwn(API_ERROR_GUIDANCE, code)
		? API_ERROR_GUIDANCE[code]
		: undefined;
};

export {
	API_ERROR_GUIDANCE,
	CHECKOUT_PROMPT_PENDING_GUIDANCE,
	CHECKOUT_SESSION_NOT_PAYABLE_REASONS,
	type CheckoutSessionNotPayableReason,
	checkoutSessionNotPayableGuidance,
	darajaCallbackRateLimitGuidance,
	PAY_LINK_PROMPT_PENDING_GUIDANCE,
	PAY_LINK_UNAVAILABLE_REASONS,
	type PayLinkUnavailableReason,
	payLinkUnavailableGuidance,
	paymentMethodInactiveGuidance,
	paymentPromptLimitGuidance,
	rateLimitGuidance,
} from "./api-error-agent";
export {
	DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
	DARAJA_B2C_ERROR_CODES,
	DARAJA_ERROR_CODES as DARAJA_COLLECT_ERROR_CODES,
	DARAJA_REVERSAL_ERROR_CODES,
} from "./providers/daraja/error-codes";
export { DARAJA_ERROR_CODES } from "./providers/daraja/registry";
export {
	PAYMENT_ERROR_DEFINITIONS,
	type PaymentErrorCode,
	type PaymentErrorDefinition,
	type PaymentErrorWording,
	type ProviderErrorContext,
	type ProviderErrors,
	renderPaymentErrorDefinition,
} from "./payment-error-definitions";
export {
	MPESA_ERROR_DEFINITIONS,
	MPESA_NETWORK,
	MPESA_PROVIDER_ERRORS,
	type MpesaErrorCode,
} from "./providers/daraja/provider-errors";

export class ApiError extends Error {
	errorCode: string;
	statusCode: Status;
	context?: Record<string, unknown>;
	requestId?: string;
	timestamp?: number;
	headers?: Record<string, string>;
	guidance?: ErrorGuidance;

	constructor(
		message: string,
		errorCode: string,
		statusCode: Status,
		context?: Record<string, unknown>,
		requestId?: string,
		timestamp?: number,
	) {
		super(message);
		this.errorCode = errorCode;
		this.statusCode = statusCode;
		this.requestId = requestId;
		this.timestamp = timestamp;
		this.context = context;
		initializeError(this, "API_ERROR");
	}
}

export const isApiError = (value: unknown): value is ApiError =>
	value instanceof ApiError ||
	(value instanceof Error &&
		"errorCode" in value &&
		typeof value.errorCode === "string" &&
		"statusCode" in value &&
		typeof value.statusCode === "number");

export class IdempotencyKeyRequiredError extends ApiError {
	constructor(scope: string) {
		super(
			"An idempotency key is required for this operation.",
			"IDEMPOTENCY_KEY_REQUIRED",
			400 as Status,
			{ scope },
		);
		initializeError(this, "IdempotencyKeyRequiredError");
	}
}

export class IdempotencyKeyTooLongError extends ApiError {
	constructor(maxLength: number) {
		super(
			`The Idempotency-Key header is longer than ${maxLength} characters.`,
			"IDEMPOTENCY_KEY_TOO_LONG",
			400 as Status,
			{ max_length: maxLength },
		);
		initializeError(this, "IdempotencyKeyTooLongError");
	}
}

/** A list cursor query parameter. */
export type CursorParam = "starting_after" | "ending_before";

export class InvalidCursorError extends ApiError {
	constructor(param: CursorParam) {
		super(
			`${param} is not the id of an object in this list.`,
			"INVALID_CURSOR",
			400 as Status,
			{ param, location: "query" },
		);
		initializeError(this, "InvalidCursorError");
	}
}

export class InvalidTimeZoneError extends ApiError {
	constructor(value: string) {
		super(
			`${value} is not an IANA time zone name.`,
			"INVALID_TIME_ZONE",
			400 as Status,
			{ param: "time_zone", location: "body" },
		);
		initializeError(this, "InvalidTimeZoneError");
	}
}

export class IdempotencyKeyReuseError extends ApiError {
	constructor(scope: string) {
		super(
			"This idempotency key was already used with a different request.",
			"IDEMPOTENCY_KEY_REUSE",
			422 as Status,
			{ scope },
		);
		initializeError(this, "IdempotencyKeyReuseError");
	}
}

export class IdempotencyInProgressError extends ApiError {
	constructor(scope: string) {
		super(
			"A request with this idempotency key is already being processed.",
			"IDEMPOTENCY_IN_PROGRESS",
			409 as Status,
			{ scope },
		);
		initializeError(this, "IdempotencyInProgressError");
	}
}

/** Thrown when the first request with this idempotency key failed. */
export class IdempotencyRequestFailedError extends ApiError {
	constructor(scope: string) {
		super(
			"The original request with this idempotency key failed. Retry with a new idempotency key.",
			"IDEMPOTENCY_REQUEST_FAILED",
			409 as Status,
			{ scope },
		);
		initializeError(this, "IdempotencyRequestFailedError");
	}
}

export class IdempotencyRecordExpiredError extends ApiError {
	constructor(scope: string) {
		super(
			"This idempotency record has expired. Retry with a new idempotency key.",
			"IDEMPOTENCY_RECORD_EXPIRED",
			409 as Status,
			{ scope },
		);
		initializeError(this, "IdempotencyRecordExpiredError");
	}
}

/** Thrown when another request took over this idempotency record before this one finished. */
export class IdempotencyOwnershipLostError extends ApiError {
	constructor(recordId: string) {
		super(
			"Idempotency ownership was taken over; this operation can no longer commit its result.",
			"IDEMPOTENCY_OWNERSHIP_LOST",
			409 as Status,
			{ record_id: recordId },
		);
		initializeError(this, "IdempotencyOwnershipLostError");
	}
}

export type DatabaseTransactionRequirement =
	| "adapter_transactions"
	| "async_local_storage";

/** Thrown when an operation needs a database transaction that the server cannot open. */
export class DatabaseTransactionsRequiredError extends ApiError {
	constructor(missing: DatabaseTransactionRequirement) {
		super(
			missing === "async_local_storage"
				? "Database transactions need AsyncLocalStorage from node:async_hooks, and this runtime has none. Run the server on Node.js 24 or later."
				: "Payment settlement, refunds, ledger postings, subscription period invoices, invoice finalize, pay, void and mark-uncollectible, invoice item create, update and delete, and credit grants and revocations need database transactions, and this database adapter has them turned off. Remove transaction: false from the database option.",
			"DATABASE_TRANSACTIONS_REQUIRED",
			500 as Status,
			{ missing },
		);
		initializeError(this, "DatabaseTransactionsRequiredError");
	}
}

export const TEST_CLOCK_OUTCOMES = [
	"success",
	"insufficient_funds",
	"no_response",
	"cancelled",
	"wrong_pin",
] as const;

export type TestClockOutcomeName = (typeof TEST_CLOCK_OUTCOMES)[number];

export class TestClocksDisabledError extends ApiError {
	constructor() {
		super(
			"Test clocks are turned off. Set testClocks: true in createSenly and run the app with NODE_ENV=development to use them.",
			"TEST_CLOCKS_DISABLED",
			404 as Status,
			{},
		);
		initializeError(this, "TestClocksDisabledError");
	}
}

/** Thrown at startup when test clocks are enabled outside development. */
export class TestClocksNotAllowedInProductionError extends ApiError {
	constructor(nodeEnv: string) {
		super(
			"Test clocks need NODE_ENV=development. Set NODE_ENV=development or remove testClocks: true from this config.",
			"TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION",
			500 as Status,
			{ node_env: nodeEnv },
		);
		initializeError(this, "TestClocksNotAllowedInProductionError");
	}
}

export class TestClockNotFoundError extends ApiError {
	constructor(testClockId: string) {
		super(
			"No test clock with this id. List clocks to find the right one.",
			"TEST_CLOCK_NOT_FOUND",
			404 as Status,
			{ test_clock_id: testClockId },
		);
		initializeError(this, "TestClockNotFoundError");
	}
}

export class ProviderCallbackNotFoundError extends ApiError {
	constructor(providerCallbackId: string) {
		super(
			"No provider callback with this id. List callbacks to find the right one.",
			"PROVIDER_CALLBACK_NOT_FOUND",
			404 as Status,
			{ provider_callback_id: providerCallbackId },
		);
		initializeError(this, "ProviderCallbackNotFoundError");
	}
}

/** Thrown at startup when a `dunning` option in createSenly is outside its allowed range. */
export class InvalidDunningConfigError extends ApiError {
	constructor(input: { field: string; allowed: string }) {
		super(
			`dunning.${input.field} is out of range. Set it to ${input.allowed}, or remove it to use the default.`,
			"INVALID_DUNNING_CONFIG",
			500 as Status,
			{ field: input.field, allowed: input.allowed },
		);
		initializeError(this, "InvalidDunningConfigError");
	}
}

/** Thrown when the `dunning` override of a subscription or product has a field outside its allowed range. */
export class InvalidDunningOverrideError extends ApiError {
	constructor(input: { field: string; allowed: string }) {
		super(
			`dunning.${input.field} is out of range. Set it to ${input.allowed}, or remove it to inherit the instance setting.`,
			"INVALID_DUNNING_OVERRIDE",
			400 as Status,
			{
				param: `dunning.${input.field}`,
				location: "body",
				field: input.field,
				allowed: input.allowed,
			},
		);
		initializeError(this, "InvalidDunningOverrideError");
	}
}

/** Thrown at startup when a `subscriptions` reminder lead in createSenly is outside its allowed range. */
export class InvalidReminderLeadConfigError extends ApiError {
	constructor(input: { field: string; allowed: string }) {
		super(
			`subscriptions.${input.field} is out of range. Set it to ${input.allowed}, or remove it to use the default.`,
			"INVALID_REMINDER_LEAD_CONFIG",
			500 as Status,
			{ field: input.field, allowed: input.allowed },
		);
		initializeError(this, "InvalidReminderLeadConfigError");
	}
}

/** Thrown at startup when the instance webhook secret does not decode to 24 to 64 bytes. */
export class InvalidInstanceWebhookSecretError extends ApiError {
	constructor(input: {
		source: "SENLY_WEBHOOK_SECRET" | "secret";
		problem: string;
	}) {
		const name =
			input.source === "secret" ? "The secret option" : "SENLY_WEBHOOK_SECRET";
		super(
			`${name} ${input.problem}. Set it to base64 or base64url of 24 to 64 random bytes, such as the output of openssl rand -hex 32, then restart the server.`,
			"INVALID_INSTANCE_WEBHOOK_SECRET",
			500 as Status,
			{ source: input.source, min_bytes: 24, max_bytes: 64 },
		);
		initializeError(this, "InvalidInstanceWebhookSecretError");
	}
}

export type SecretInOptionsReason =
	| "unknown_option"
	| "secret_name"
	| "url_userinfo";

/** Thrown at startup when createSenly options hold an unknown option, a secret-named key or a URL with credentials. */
export class SecretInOptionsError extends ApiError {
	constructor(input: {
		path: string;
		reason: SecretInOptionsReason;
		env: string | readonly string[] | null;
	}) {
		const problem =
			input.reason === "unknown_option"
				? `${input.path} is not a createSenly option`
				: input.reason === "secret_name"
					? `The createSenly option ${input.path} holds a secret`
					: `The createSenly option ${input.path} holds a URL with a user name or password`;
		const names = input.env === null ? [] : [input.env].flat();
		const variables =
			names.length > 1
				? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
				: names[0];
		const fix =
			variables === undefined
				? `Remove ${input.path} from createSenly`
				: `Set ${variables} in the environment and remove ${input.path} from createSenly`;
		// SAFETY: 500 is a literal HTTP status that better-call's Status union lists.
		super(
			`${problem}. ${fix}, then restart the server.`,
			"SECRET_IN_OPTIONS",
			500 as Status,
			{ path: input.path, reason: input.reason, env: input.env },
		);
		initializeError(this, "SecretInOptionsError");
	}
}

/** Thrown at start, and logged by a running process, when the stored schema version is not the one the build needs. */
export class SchemaVersionMismatchError extends ApiError {
	constructor(input: { stored: string | null; expected: string | null }) {
		super(
			input.expected === null
				? `The database is at schema version ${input.stored}, which this build does not serve. Deploy the build that needs ${input.stored}.`
				: input.stored === null
					? `The database has no schema version (senly_migrations is missing or empty) and this build needs ${input.expected}. Run senly migrate with this build, then start it again.`
					: `The database is at schema version ${input.stored} and this build needs ${input.expected}. Run senly migrate with this build, or deploy the build that needs ${input.stored}.`,
			"SCHEMA_VERSION_MISMATCH",
			503 as Status,
			{ stored_version: input.stored, expected_version: input.expected },
		);
		initializeError(this, "SchemaVersionMismatchError");
	}
}

/** Thrown at start while a `senly migrate` run has not cleared the migrating row. */
export class SchemaMigratingError extends ApiError {
	constructor(input: { since: string; target: string | null }) {
		super(
			`senly migrate has not finished: the database has been migrating since ${input.since}${input.target === null ? "" : ` to ${input.target}`}. Start Senly after the run ends; if the run stopped, run senly migrate again.`,
			"SCHEMA_MIGRATING",
			503 as Status,
			{ migrating_since: input.since, target: input.target },
		);
		initializeError(this, "SchemaMigratingError");
	}
}

/** Thrown by a transaction that saves a payment attempt or receipt when the database stores the other payment mode. */
export class PaymentInstanceModeChangedError extends ApiError {
	constructor(input: { stored: "live" | "test"; running: "live" | "test" }) {
		super(
			`The database takes ${input.stored} payments and this server runs with ${input.running} payment credentials, so Senly saved nothing. Start the server with ${input.stored} credentials, or point it at a database created for ${input.running} payments.`,
			"INSTANCE_MODE_CHANGED",
			// SAFETY: 503 is a literal HTTP status in better-call's Status union.
			503 as Status,
			{ stored_mode: input.stored, running_mode: input.running },
		);
		initializeError(this, "PaymentInstanceModeChangedError");
	}
}

export class TestClockTimeBackwardsError extends ApiError {
	constructor(input: {
		testClockId: string;
		frozenTime: number;
		requestedTo: number;
	}) {
		super(
			"Test clocks only move forward. Choose a time after the clock's current time.",
			"TEST_CLOCK_TIME_BACKWARDS",
			400 as Status,
			{
				test_clock_id: input.testClockId,
				frozen_time: input.frozenTime,
				requested_to: input.requestedTo,
			},
		);
		initializeError(this, "TestClockTimeBackwardsError");
	}
}

export class TestClockAdvancingError extends ApiError {
	constructor(input: { testClockId: string; advanceTarget: number }) {
		super(
			"This test clock is already advancing. Wait for test_clock.ready, then advance again.",
			"TEST_CLOCK_ADVANCING",
			409 as Status,
			{ test_clock_id: input.testClockId, advance_target: input.advanceTarget },
		);
		initializeError(this, "TestClockAdvancingError");
	}
}

export class TestClockAdvanceTooFarError extends ApiError {
	constructor(input: {
		testClockId: string;
		requestedTo: number;
		latestAllowedTo: number;
		limit: "two_billing_periods" | "two_years";
	}) {
		const span =
			input.limit === "two_years" ? "two years" : "two billing periods";
		super(
			`This advance covers more than ${span}. Advance to the latest allowed time, then advance again.`,
			"TEST_CLOCK_ADVANCE_TOO_FAR",
			400 as Status,
			{
				test_clock_id: input.testClockId,
				requested_to: input.requestedTo,
				latest_allowed_to: input.latestAllowedTo,
				limit: input.limit,
			},
		);
		initializeError(this, "TestClockAdvanceTooFarError");
	}
}

export class TestClockNoNextEventError extends ApiError {
	constructor(input: {
		testClockId: string;
		frozenTime: number;
		searchedTo: number;
	}) {
		super(
			"No billing event is due on this test clock before the latest allowed advance time. Create or change a subscription, or advance to a time.",
			"TEST_CLOCK_NO_NEXT_EVENT",
			409 as Status,
			{
				test_clock_id: input.testClockId,
				frozen_time: input.frozenTime,
				searched_to: input.searchedTo,
			},
		);
		initializeError(this, "TestClockNoNextEventError");
	}
}

export class TestClockCustomerLimitError extends ApiError {
	constructor(testClockId: string) {
		super(
			"A test clock holds at most 100 customers. Create another clock for more.",
			"TEST_CLOCK_CUSTOMER_LIMIT",
			400 as Status,
			{ test_clock_id: testClockId, limit: 100 },
		);
		initializeError(this, "TestClockCustomerLimitError");
	}
}

export class TestClockCustomerImmutableError extends ApiError {
	constructor(input: { customerId: string; testClockId: string | null }) {
		super(
			"A customer's test clock is set when the customer is created and can't change. Create a new customer on the other clock.",
			"TEST_CLOCK_CUSTOMER_IMMUTABLE",
			400 as Status,
			{ customer_id: input.customerId, test_clock_id: input.testClockId },
		);
		initializeError(this, "TestClockCustomerImmutableError");
	}
}

export class InvalidTestClockOutcomeError extends ApiError {
	constructor(input: { outcome: string; allowed: readonly string[] }) {
		super(
			"Unknown payment outcome. Use one of the allowed outcomes.",
			"INVALID_TEST_CLOCK_OUTCOME",
			400 as Status,
			{ outcome: input.outcome, allowed: [...input.allowed] },
		);
		initializeError(this, "InvalidTestClockOutcomeError");
	}
}

export class TestClockAccountNotOnClockError extends ApiError {
	constructor(input: {
		testClockId: string;
		account: string;
		customerId: string;
	}) {
		super(
			"This paybill account belongs to a customer outside this clock. Use an account on this clock, or an unknown account to test unmatched payments.",
			"TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK",
			400 as Status,
			{
				test_clock_id: input.testClockId,
				account: input.account,
				customer_id: input.customerId,
			},
		);
		initializeError(this, "TestClockAccountNotOnClockError");
	}
}

export class ReportRangeTooLargeError extends ApiError {
	constructor(input: {
		interval: string;
		start: number;
		end: number;
		limit: number;
	}) {
		super(
			`A report covers at most ${input.limit} periods. Shorten the range or use a longer interval.`,
			"REPORT_RANGE_TOO_LARGE",
			400 as Status,
			{
				interval: input.interval,
				start: input.start,
				end: input.end,
				limit: input.limit,
			},
		);
		initializeError(this, "ReportRangeTooLargeError");
	}
}

export class TestClockAdvanceFailedError extends ApiError {
	constructor(input: {
		testClockId: string;
		failedAt: number;
		event: { type: string; id: string };
		cause: { code: string; message: string };
	}) {
		super(
			"The test clock stopped at an event that failed. See the cause, fix it, and advance again to resume.",
			"TEST_CLOCK_ADVANCE_FAILED",
			500 as Status,
			{
				test_clock_id: input.testClockId,
				failed_at: input.failedAt,
				event: { type: input.event.type, id: input.event.id },
				cause: { code: input.cause.code, message: input.cause.message },
			},
		);
		initializeError(this, "TestClockAdvanceFailedError");
	}
}

export class TestClockWaitTimeoutError extends ApiError {
	constructor(input: { testClockId: string; timeoutMs: number }) {
		super(
			"The test clock was still advancing when the wait ended. Check that a worker processes the test-clock-advance queue, or wait longer.",
			"TEST_CLOCK_WAIT_TIMEOUT",
			504 as Status,
			{ test_clock_id: input.testClockId, timeout_ms: input.timeoutMs },
		);
		initializeError(this, "TestClockWaitTimeoutError");
	}
}

export class ProviderDuplicateEventIgnored extends Error {
	constructor(provider: string, eventId: string) {
		super(`Duplicate ${provider} provider event ignored.`);
		this.code = "PROVIDER_DUPLICATE_EVENT_IGNORED";
		this.provider = provider;
		this.eventId = eventId;
		initializeError(this, "ProviderDuplicateEventIgnored");
	}

	code: string;
	provider: string;
	eventId: string;
}

export class InvalidProviderStateTransitionError extends Error {
	constructor(message: string) {
		super(message);
		this.code = "INVALID_PROVIDER_STATE_TRANSITION";
		initializeError(this, "InvalidProviderStateTransitionError");
	}

	code: string;
}

export class ValidationError extends Error {
	field: string;
	value: Primitive;

	constructor(message: string, field: string, value: Primitive) {
		super(message);
		this.field = field;
		this.value = value;
		initializeError(this, "VALIDATION_ERROR");
	}
}

export class SenlyError extends Error {
	constructor(message: string, opts?: { cause?: unknown | undefined }) {
		super(message);
		initializeError(this, "SENLY_ERROR", opts?.cause);
	}
}

/** Install commands for one package, keyed by package manager. */
export type PackageInstallCommands = {
	npm: string;
	pnpm: string;
	yarn: string;
	bun: string;
};

/** Thrown when a feature needs an optional package that is not installed. */
export class OptionalPackageMissingError extends SenlyError {
	readonly packageName: string;
	readonly purpose: string;
	readonly installCommands: PackageInstallCommands;

	constructor(
		packageName: string,
		purpose: string,
		opts?: { cause?: unknown | undefined },
	) {
		const installCommands: PackageInstallCommands = {
			npm: `npm install ${packageName}`,
			pnpm: `pnpm add ${packageName}`,
			yarn: `yarn add ${packageName}`,
			bun: `bun add ${packageName}`,
		};
		super(
			[
				`${purpose} needs the package "${packageName}". The package is not installed. Install it with one of:`,
				`  ${installCommands.npm}`,
				`  ${installCommands.pnpm}`,
				`  ${installCommands.yarn}`,
				`  ${installCommands.bun}`,
			].join("\n"),
			opts,
		);
		initializeError(this, "OptionalPackageMissingError", opts?.cause);
		this.packageName = packageName;
		this.purpose = purpose;
		this.installCommands = installCommands;
	}
}

/** The only error a payment provider adapter may throw: the call could not run. */
export class ProviderUnavailableError extends SenlyError {
	readonly code = "PROVIDER_UNAVAILABLE";
	readonly source: number | null;
	readonly retryAfterMs: number | null;

	constructor(
		options: { source?: number | null; retryAfterMs?: number | null } = {},
	) {
		super("The payment provider could not be reached.");
		this.name = "ProviderUnavailableError";
		this.source = options.source ?? null;
		this.retryAfterMs = options.retryAfterMs ?? null;
	}
}

export {
	SenlyEnvEncryptedError,
	type SenlyEnvEncryptedReason,
} from "@senly/std-env";

export class WebhookVerificationError extends Error {
	constructor(
		message: string,
		public readonly code:
			| "MISSING_HEADERS"
			| "INVALID_TIMESTAMP"
			| "TIMESTAMP_TOO_OLD"
			| "TIMESTAMP_TOO_NEW"
			| "SIGNATURE_MISMATCH"
			| "INVALID_SECRET",
	) {
		super(message);
		initializeError(this, "WebhookVerificationError");
	}
}

export class WebhookDeliveryError extends Error {
	retryable: boolean;
	retryAfterMs?: number;
	disableEndpoint?: "gone";
	retryDelayMs?: number;
	countsAsEndpointFailure: boolean;

	constructor(
		message: string,
		retryable = true,
		options: {
			retryAfterMs?: number;
			disableEndpoint?: "gone";
			retryDelayMs?: number;
			countsAsEndpointFailure?: boolean;
		} = {},
	) {
		super(message);
		this.retryable = retryable;
		this.retryAfterMs = options.retryAfterMs;
		this.disableEndpoint = options.disableEndpoint;
		this.retryDelayMs = options.retryDelayMs;
		this.countsAsEndpointFailure = options.countsAsEndpointFailure ?? true;
		initializeError(this, "WebhookDeliveryError");
	}
}

export class EmailDeliveryError extends Error {
	provider: string;
	retryable: boolean;

	constructor(
		message: string,
		opts: {
			provider: string;
			retryable?: boolean;
			cause?: unknown;
		},
	) {
		super(message);
		this.provider = opts.provider;
		this.retryable = opts.retryable ?? true;
		initializeError(this, "EmailDeliveryError", opts.cause);
	}
}

export class CodedError extends Error {
	code: string;

	constructor(message: string, code: string) {
		super(message);
		this.code = code;
		initializeError(this, "CodedError");
	}
}

export class EndpointError extends Error {
	readonly cause: unknown;
	readonly requestContext: PersistenceErrorRequestContext;

	constructor(cause: unknown, requestContext: PersistenceErrorRequestContext) {
		super(cause instanceof Error ? cause.message : "Unhandled endpoint error");

		this.name = "ENDPOINT_ERROR";
		this.cause = cause;
		this.requestContext = requestContext;
	}
}

export class SchemaValidationError extends Error {
	readonly code: ValidationErrorCode;
	readonly context: Record<string, unknown>;

	constructor(
		code: ValidationErrorCode,
		message: string,
		context: Record<string, unknown> = {},
	) {
		super(message);
		this.name = "SchemaValidationError";
		this.code = code;
		this.context = context;
	}
}

export class DrizzleAdapterError extends Error {
	readonly code: DrizzleAdapterErrorCode;

	constructor(code: DrizzleAdapterErrorCode, message: string) {
		super(`${code}: ${message}`);
		this.code = code;
		this.name = "DrizzleAdapterError";
	}
}
