import { describe, expect, it } from "vitest";

import {
	ApiError,
	CodedError,
	DrizzleAdapterError,
	EmailDeliveryError,
	EndpointError,
	IdempotencyInProgressError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
	IdempotencyOwnershipLostError,
	IdempotencyRecordExpiredError,
	IdempotencyRequestFailedError,
	SchemaValidationError,
	SenlyError,
	WebhookDeliveryError,
	WebhookVerificationError,
} from "../src/index.js";

describe("base error initialization", () => {
	it("preserves API error metadata", () => {
		const error = new ApiError(
			"Invalid request",
			"INVALID_REQUEST",
			400,
			{ field: "email" },
			"req_123",
			1_725_000_000,
		);

		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe("API_ERROR");
		expect(error).toMatchObject({
			message: "Invalid request",
			errorCode: "INVALID_REQUEST",
			statusCode: 400,
			context: { field: "email" },
			requestId: "req_123",
			timestamp: 1_725_000_000,
		});
	});

	it("preserves an explicit cause", () => {
		const cause = new Error("database unavailable");
		const error = new SenlyError("operation failed", { cause });

		expect(error.name).toBe("SENLY_ERROR");
		expect(error.cause).toBe(cause);
	});
});

describe("specialized API errors", () => {
	it.each([
		[
			new IdempotencyKeyRequiredError("customers.create"),
			"IdempotencyKeyRequiredError",
			"IDEMPOTENCY_KEY_REQUIRED",
			400,
		],
		[
			new IdempotencyKeyReuseError("customers.create"),
			"IdempotencyKeyReuseError",
			"IDEMPOTENCY_KEY_REUSE",
			400,
		],
		[
			new IdempotencyInProgressError("customers.create"),
			"IdempotencyInProgressError",
			"IDEMPOTENCY_IN_PROGRESS",
			409,
		],
		[
			new IdempotencyRecordExpiredError("customers.create"),
			"IdempotencyRecordExpiredError",
			"IDEMPOTENCY_RECORD_EXPIRED",
			409,
		],
		[
			new IdempotencyRequestFailedError("customers.create"),
			"IdempotencyRequestFailedError",
			"IDEMPOTENCY_REQUEST_FAILED",
			409,
		],
	] as const)("sets %s metadata", (error, name, code, statusCode) => {
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			name,
			errorCode: code,
			statusCode,
			context: { scope: "customers.create" },
		});
	});

	it("records the owner whose idempotency lease was lost", () => {
		const error = new IdempotencyOwnershipLostError("idem_123");

		expect(error).toMatchObject({
			name: "IdempotencyOwnershipLostError",
			errorCode: "IDEMPOTENCY_OWNERSHIP_LOST",
			statusCode: 409,
			context: { record_id: "idem_123" },
		});
	});
});

describe("delivery and verification errors", () => {
	it("defaults delivery failures to retryable", () => {
		expect(new WebhookDeliveryError("temporary failure")).toMatchObject({
			name: "WebhookDeliveryError",
			retryable: true,
		});
		expect(
			new WebhookDeliveryError("invalid destination", false).retryable,
		).toBe(false);
	});

	it("preserves email provider, retryability, and cause", () => {
		const cause = new Error("provider timeout");
		const error = new EmailDeliveryError("email failed", {
			provider: "postmark",
			retryable: false,
			cause,
		});

		expect(error).toMatchObject({
			name: "EmailDeliveryError",
			provider: "postmark",
			retryable: false,
			cause,
		});
	});

	it("preserves webhook verification codes", () => {
		const error = new WebhookVerificationError(
			"signature mismatch",
			"SIGNATURE_MISMATCH",
		);

		expect(error).toMatchObject({
			name: "WebhookVerificationError",
			code: "SIGNATURE_MISMATCH",
		});
	});
});

describe("schema and persistence errors", () => {
	it("wraps endpoint failures with request context", () => {
		const cause = new Error("connection failed");
		const error = new EndpointError(cause, {
			method: "POST",
			path: "/customers",
			requestId: "req_456",
		});

		expect(error).toMatchObject({
			name: "ENDPOINT_ERROR",
			message: "connection failed",
			cause,
			requestContext: {
				method: "POST",
				path: "/customers",
				requestId: "req_456",
			},
		});
	});

	it("uses a safe message for non-Error endpoint failures", () => {
		expect(new EndpointError("failure", {})).toMatchObject({
			message: "Unhandled endpoint error",
			cause: "failure",
		});
	});

	it("preserves schema and adapter error codes", () => {
		expect(
			new SchemaValidationError("TABLE_DUPLICATE_COLUMN", "Duplicate column", {
				column: "id",
			}),
		).toMatchObject({
			name: "SchemaValidationError",
			code: "TABLE_DUPLICATE_COLUMN",
			context: { column: "id" },
		});

		expect(
			new DrizzleAdapterError("INVALID_PROVIDER", "Unsupported driver"),
		).toMatchObject({
			name: "DrizzleAdapterError",
			code: "INVALID_PROVIDER",
			message: "INVALID_PROVIDER: Unsupported driver",
		});

		expect(new CodedError("duplicate", "DUPLICATE")).toMatchObject({
			name: "CodedError",
			code: "DUPLICATE",
		});
	});
});
