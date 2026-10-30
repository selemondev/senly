import type { Status } from "better-call";
import type { Primitive } from "zod/v3";

import { ERROR_REGISTRY } from "./constants";
import { getProviderAdapter } from "./providers/utils";
import type {
	DrizzleAdapterErrorCode,
	ErrorResponse,
	IndexableRegistry,
	PersistenceErrorRequestContext,
	ProviderErrorCode,
	ProviderId,
	ValidationErrorCode,
} from "./types";
import { initializeError } from "./utils";
export const createProviderError = (
	provider: ProviderId,
	providerResultCode: ProviderErrorCode,
): ErrorResponse => {
	const adapter = getProviderAdapter(provider);
	const registry = ERROR_REGISTRY[provider] as unknown as IndexableRegistry;
	const canonicalCode = adapter.mapErrorCode(providerResultCode);
	const errorDefinition = registry[canonicalCode] ?? registry.unknown_error;

	return {
		error: {
			provider,
			statusCode: errorDefinition.statusCode as Status,
			code: errorDefinition.code,
			type: errorDefinition.type,
			message: errorDefinition.message,
			details: {
				description: errorDefinition.description,
				url: errorDefinition.url,
			},
		},
	};
};
export class ApiError extends Error {
	errorCode: string;
	statusCode: Status;
	context?: Record<string, unknown>;
	requestId?: string;
	timestamp?: number;
	headers?: Record<string, string>;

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

/** True for an ApiError, including one built by a second installed copy of this package, where `instanceof` fails. */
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

export class IdempotencyKeyReuseError extends ApiError {
	constructor(scope: string) {
		super(
			"This idempotency key was already used with a different request.",
			"IDEMPOTENCY_KEY_REUSE",
			400 as Status,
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

/** A key whose first request failed is not re-run, because some failures are recorded after the resource write committed. */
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

/** Thrown inside the transaction when a stale idempotency owner tries to finish a taken-over record, so the mutation rolls back. */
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

/** Thrown at startup, not from a request; the 500 status only matters if it ever reaches a response. */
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

export class WebhookVerificationError extends Error {
	constructor(
		message: string,
		public readonly code:
			| "MISSING_HEADERS"
			| "INVALID_TIMESTAMP"
			| "TIMESTAMP_TOO_OLD"
			| "TIMESTAMP_TOO_NEW"
			| "SIGNATURE_MISMATCH",
	) {
		super(message);
		initializeError(this, "WebhookVerificationError");
	}
}

export class WebhookDeliveryError extends Error {
	retryable: boolean;

	constructor(message: string, retryable = true) {
		super(message);
		this.retryable = retryable;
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
