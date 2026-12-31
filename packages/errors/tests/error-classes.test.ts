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
	InvalidTestClockOutcomeError,
	OptionalPackageMissingError,
	SchemaValidationError,
	SenlyError,
	TestClockAccountNotOnClockError,
	TestClockAdvanceFailedError,
	TestClockAdvanceTooFarError,
	TestClockAdvancingError,
	TestClockCustomerImmutableError,
	TestClockCustomerLimitError,
	TestClockNoNextEventError,
	TestClockNotFoundError,
	TestClocksDisabledError,
	TestClocksNotAllowedInProductionError,
	TestClockTimeBackwardsError,
	TestClockWaitTimeoutError,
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
			422,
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

describe("test clock errors", () => {
	it.each([
		[
			"TestClocksDisabledError",
			() => new TestClocksDisabledError(),
			"TEST_CLOCKS_DISABLED",
			404,
			{},
			"Test clocks are turned off. Set testClocks: true in createSenly and run the app with NODE_ENV=development to use them.",
		],
		[
			"TestClocksNotAllowedInProductionError",
			() => new TestClocksNotAllowedInProductionError("test"),
			"TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION",
			500,
			{ node_env: "test" },
			"Test clocks need NODE_ENV=development. Set NODE_ENV=development or remove testClocks: true from this config.",
		],
		[
			"TestClockNotFoundError",
			() => new TestClockNotFoundError("clock_1"),
			"TEST_CLOCK_NOT_FOUND",
			404,
			{ test_clock_id: "clock_1" },
			"No test clock with this id. List clocks to find the right one.",
		],
		[
			"TestClockTimeBackwardsError",
			() =>
				new TestClockTimeBackwardsError({
					testClockId: "clock_1",
					frozenTime: 200,
					requestedTo: 100,
				}),
			"TEST_CLOCK_TIME_BACKWARDS",
			400,
			{ test_clock_id: "clock_1", frozen_time: 200, requested_to: 100 },
			"Test clocks only move forward. Choose a time after the clock's current time.",
		],
		[
			"TestClockAdvancingError",
			() =>
				new TestClockAdvancingError({
					testClockId: "clock_1",
					advanceTarget: 300,
				}),
			"TEST_CLOCK_ADVANCING",
			409,
			{ test_clock_id: "clock_1", advance_target: 300 },
			"This test clock is already advancing. Wait for test_clock.ready, then advance again.",
		],
		[
			"TestClockAdvanceTooFarError",
			() =>
				new TestClockAdvanceTooFarError({
					testClockId: "clock_1",
					requestedTo: 200,
					latestAllowedTo: 150,
					limit: "two_billing_periods",
				}),
			"TEST_CLOCK_ADVANCE_TOO_FAR",
			400,
			{
				test_clock_id: "clock_1",
				requested_to: 200,
				latest_allowed_to: 150,
				limit: "two_billing_periods",
			},
			"This advance covers more than two billing periods. Advance to the latest allowed time, then advance again.",
		],
		[
			"TestClockAdvanceTooFarError",
			() =>
				new TestClockAdvanceTooFarError({
					testClockId: "clock_1",
					requestedTo: 200,
					latestAllowedTo: 150,
					limit: "two_years",
				}),
			"TEST_CLOCK_ADVANCE_TOO_FAR",
			400,
			{
				test_clock_id: "clock_1",
				requested_to: 200,
				latest_allowed_to: 150,
				limit: "two_years",
			},
			"This advance covers more than two years. Advance to the latest allowed time, then advance again.",
		],
		[
			"TestClockNoNextEventError",
			() =>
				new TestClockNoNextEventError({
					testClockId: "clock_1",
					frozenTime: 100,
					searchedTo: 150,
				}),
			"TEST_CLOCK_NO_NEXT_EVENT",
			409,
			{ test_clock_id: "clock_1", frozen_time: 100, searched_to: 150 },
			"No billing event is due on this test clock before the latest allowed advance time. Create or change a subscription, or advance to a time.",
		],
		[
			"TestClockCustomerLimitError",
			() => new TestClockCustomerLimitError("clock_1"),
			"TEST_CLOCK_CUSTOMER_LIMIT",
			400,
			{ test_clock_id: "clock_1", limit: 100 },
			"A test clock holds at most 100 customers. Create another clock for more.",
		],
		[
			"TestClockCustomerImmutableError",
			() =>
				new TestClockCustomerImmutableError({
					customerId: "cus_1",
					testClockId: null,
				}),
			"TEST_CLOCK_CUSTOMER_IMMUTABLE",
			400,
			{ customer_id: "cus_1", test_clock_id: null },
			"A customer's test clock is set when the customer is created and can't change. Create a new customer on the other clock.",
		],
		[
			"InvalidTestClockOutcomeError",
			() =>
				new InvalidTestClockOutcomeError({
					outcome: "lost_phone",
					allowed: [
						"success",
						"insufficient_funds",
						"no_response",
						"cancelled",
						"wrong_pin",
					],
				}),
			"INVALID_TEST_CLOCK_OUTCOME",
			400,
			{
				outcome: "lost_phone",
				allowed: [
					"success",
					"insufficient_funds",
					"no_response",
					"cancelled",
					"wrong_pin",
				],
			},
			"Unknown payment outcome. Use one of the allowed outcomes.",
		],
		[
			"TestClockAccountNotOnClockError",
			() =>
				new TestClockAccountNotOnClockError({
					testClockId: "clock_1",
					account: "ACC-1",
					customerId: "cus_2",
				}),
			"TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK",
			400,
			{ test_clock_id: "clock_1", account: "ACC-1", customer_id: "cus_2" },
			"This payment account belongs to a customer outside this clock. Use an account on this clock, or an unknown account to test unmatched payments.",
		],
		[
			"TestClockAdvanceFailedError",
			() =>
				new TestClockAdvanceFailedError({
					testClockId: "clock_1",
					failedAt: 250,
					event: { type: "subscription.renewal", id: "sub_1" },
					cause: { code: "PAYMENT_PROMPT_FAILED", message: "boom" },
				}),
			"TEST_CLOCK_ADVANCE_FAILED",
			500,
			{
				test_clock_id: "clock_1",
				failed_at: 250,
				event: { type: "subscription.renewal", id: "sub_1" },
				cause: { code: "PAYMENT_PROMPT_FAILED", message: "boom" },
			},
			"The test clock stopped at an event that failed. See the cause, fix it, and advance again to resume.",
		],
		[
			"TestClockWaitTimeoutError",
			() =>
				new TestClockWaitTimeoutError({
					testClockId: "clock_1",
					timeoutMs: 120_000,
				}),
			"TEST_CLOCK_WAIT_TIMEOUT",
			504,
			{ test_clock_id: "clock_1", timeout_ms: 120_000 },
			"The test clock was still advancing when the wait ended. Check that a worker processes the test-clock-advance queue, or wait longer.",
		],
	] as const)(
		"sets %s metadata",
		(name, create, code, statusCode, context, message) => {
			const error = create();
			expect(error).toBeInstanceOf(ApiError);
			expect(error.name).toBe(name);
			expect(error.errorCode).toBe(code);
			expect(error.statusCode).toBe(statusCode);
			expect(error.context).toEqual(context);
			expect(error.message).toBe(message);
		},
	);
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

describe("OptionalPackageMissingError", () => {
	it("prints the install command for npm, pnpm, yarn and bun", () => {
		const cause = new Error("Cannot find package 'bullmq'");
		const error = new OptionalPackageMissingError(
			"bullmq",
			"Senly background queues",
			{
				cause,
			},
		);

		expect(error).toBeInstanceOf(SenlyError);
		expect(error.name).toBe("OptionalPackageMissingError");
		expect(error.cause).toBe(cause);
		expect(error.message).toBe(
			[
				'Senly background queues needs the package "bullmq". The package is not installed. Install it with one of:',
				"  npm install bullmq",
				"  pnpm add bullmq",
				"  yarn add bullmq",
				"  bun add bullmq",
			].join("\n"),
		);
	});
});
