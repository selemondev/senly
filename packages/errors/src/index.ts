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
