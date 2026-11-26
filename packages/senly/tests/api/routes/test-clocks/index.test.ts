import {
	InvalidTestClockOutcomeError,
	TestClocksDisabledError,
	TestClocksNotAllowedInProductionError,
	TestClockTimeBackwardsError,
} from "@senly/errors";
import { TestClockStatus } from "@senly/shared";
import { afterEach, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCustomer } from "@/core/api/routes/customers/index";
import {
	advanceTestClock,
	createTestClock,
	deleteTestClock,
	listTestClocks,
	queueTestClockOutcomes,
	retrieveTestClock,
	simulateTestClockTransfer,
} from "@/core/api/routes/test-clocks/index";
import { createSenly } from "@/core/init";
import { initSenly } from "@/core/init/base";
import { TEST_CLOCK_OUTCOMES } from "@/core/test-clocks/outcomes";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RateLimiters } from "@/core/types/redis";

const pass = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: pass,
	create: pass,
	update: pass,
	delete: pass,
} as unknown as RateLimiters;

const clockId = "clock_01923f3a-7c2e-7000-8000-000000000001";
const clock: TestClockResponse = {
	id: clockId,
	object: "test_clock",
	name: "unit",
	frozen_time: 1_893_456_000,
	status: TestClockStatus.READY,
	advance_target: null,
	failure: null,
	outcome_queue: [],
	created_at: 1_893_456_000,
	updated_at: 1_893_456_000,
};

// SAFETY: the routes read only these fields before the checks under test throw.
const context = (
	testClocks: boolean,
	methods: Partial<PaymentContext["internalAdapter"]> = {},
) =>
	({
		options: { version: "2026-11-26", testClocks },
		version: "2026-11-26",
		baseURL: "https://example.test",
		internalAdapter: methods,
		runtimeEvents: { emit: () => undefined },
	}) as unknown as PaymentContext;

type Direct = (input: Record<string, unknown>) => Promise<unknown>;
const call = (endpoint: unknown, input: Record<string, unknown>) =>
	// SAFETY: better-call endpoints are callable with the request parts directly.
	(endpoint as Direct)(input);

describe("test clock routes", () => {
	test("every route fails with TEST_CLOCKS_DISABLED when testClocks is off", async () => {
		const ctx = context(false, {
			findTestClockById: async () => clock,
		});
		const params = { id: clockId };
		const calls = [
			call(createTestClock(rateLimiters), {
				body: { name: "x", frozen_time: 1_893_456_000 },
				context: ctx,
			}),
			call(listTestClocks(rateLimiters), { query: {}, context: ctx }),
			call(retrieveTestClock(rateLimiters), { params, context: ctx }),
			call(deleteTestClock(rateLimiters), { params, context: ctx }),
			call(advanceTestClock(rateLimiters), {
				params,
				body: { to: 1_893_542_400 },
				context: ctx,
			}),
			call(queueTestClockOutcomes(rateLimiters), {
				params,
				body: {
					outcomes: [{ kind: "payment", network: "mpesa", outcome: "success" }],
				},
				context: ctx,
			}),
			call(simulateTestClockTransfer(rateLimiters), {
				params,
				body: {
					network: "mpesa",
					account: "INV1",
					amount: 100,
					payer: "254708000001",
				},
				context: ctx,
			}),
			call(createCustomer(rateLimiters), {
				body: {
					email: "off@example.com",
					first_name: "Off",
					test_clock_id: clockId,
				},
				context: ctx,
			}),
		];
		const results = await Promise.allSettled(calls);
		for (const result of results) {
			expect(result).toMatchObject({
				status: "rejected",
				reason: { cause: expect.any(TestClocksDisabledError) },
			});
		}
	});

	test("advance rejects a time at or before the clock's time", async () => {
		const ctx = context(true, { findTestClockById: async () => clock });
		await expect(
			call(advanceTestClock(rateLimiters), {
				params: { id: clockId },
				body: { to: clock.frozen_time },
				context: ctx,
			}),
		).rejects.toMatchObject({
			cause: expect.objectContaining({
				constructor: TestClockTimeBackwardsError,
				errorCode: "TEST_CLOCK_TIME_BACKWARDS",
				statusCode: 400,
				context: {
					test_clock_id: clockId,
					frozen_time: clock.frozen_time,
					requested_to: clock.frozen_time,
				},
			}),
		});
	});

	test("outcomes reject an unknown outcome and list the allowed ones", async () => {
		let pushed = false;
		const ctx = context(true, {
			findTestClockById: async () => clock,
			pushTestClockOutcomes: async () => {
				pushed = true;
				return clock;
			},
		});
		await expect(
			call(queueTestClockOutcomes(rateLimiters), {
				params: { id: clockId },
				body: {
					outcomes: [
						{ kind: "payment", network: "mpesa", outcome: "success" },
						{ kind: "payment", network: "mpesa", outcome: "maybe" },
					],
				},
				context: ctx,
			}),
		).rejects.toMatchObject({
			cause: expect.objectContaining({
				constructor: InvalidTestClockOutcomeError,
				errorCode: "INVALID_TEST_CLOCK_OUTCOME",
				context: { outcome: "maybe", allowed: [...TEST_CLOCK_OUTCOMES] },
			}),
		});
		expect(pushed).toBe(false);
	});
});

describe("createSenly with testClocks", () => {
	const savedNodeEnv = process.env.NODE_ENV;
	afterEach(() => {
		process.env.NODE_ENV = savedNodeEnv;
	});

	// SAFETY: the guard runs before any option is used, so no connection is needed.
	const options = { testClocks: true } as unknown as SenlyOptions;
	const neverInit = () => new Promise<never>(() => {});

	test.each(["production", "test", "staging", undefined])(
		"throws TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION when NODE_ENV is %s",
		(nodeEnv) => {
			if (nodeEnv === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;
			expect(() => createSenly(options)).toThrow(
				TestClocksNotAllowedInProductionError,
			);
			expect(() => createSenly(options)).toThrow(
				"Test clocks need NODE_ENV=development",
			);
		},
	);

	test.each(["development", "dev"])(
		"lets test clocks start when NODE_ENV is %s",
		(nodeEnv) => {
			process.env.NODE_ENV = nodeEnv;
			expect(() => initSenly(options, neverInit)).toThrow(
				"Database is required",
			);
		},
	);
});
