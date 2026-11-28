import { ApiError, EndpointError } from "@senly/errors";
import { Currency } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCustomerBalanceTransaction } from "@/core/api/routes/customer-balance-transactions/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: every limiter lets the request through; the route under test only calls them as middleware.
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

const send = async (input: Record<string, unknown>, key: string) => {
	try {
		// SAFETY: better-call endpoints are callable with their input object.
		const response = (await (
			createCustomerBalanceTransaction(
				rateLimiters,
			) as unknown as DirectEndpoint
		)({
			...input,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: { "idempotency-key": key },
			}),
			asResponse: true,
		})) as Response;
		// SAFETY: the route answers JSON in both the success and the error shape.
		const body = (await response.json()) as { error?: { code?: string } };
		return { status: response.status, code: body.error?.code ?? null };
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return { status: Number(cause.statusCode), code: cause.errorCode };
		}
		let current: unknown = cause;
		let driverCode = "unknown";
		while (current && typeof current === "object") {
			if ("code" in current && typeof current.code === "string") {
				driverCode = current.code;
			}
			if ("constraint" in current && typeof current.constraint === "string") {
				driverCode = `${driverCode} ${current.constraint}`;
			}
			current = "cause" in current ? current.cause : null;
		}
		const answered = errorResponse(cause, "req_released_key_race");
		return {
			status: answered.status,
			code: `${answered.body.error.code}(${driverCode}; retry=${answered.body.error.agent?.retry ?? "none given"})`,
		};
	}
};

describe.skipIf(skip !== null)(
	"a same-key request racing a released Idempotency-Key (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			// SAFETY: the balance route reads only these context fields.
			context = {
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "released-key-race-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		test("concurrent same-key debits refused for an empty balance answer only CUSTOMER_BALANCE_INSUFFICIENT or IDEMPOTENCY_IN_PROGRESS", async () => {
			const outcomes: { status: number; code: string | null }[] = [];
			for (let round = 0; round < 20; round += 1) {
				const customer = await kit.internalAdapter.createCustomer({
					email: `race-${round}@example.com`,
					first_name: "Wanjiku",
					phone_number: `+2547${String(round).padStart(8, "0")}`,
				});
				const results = await Promise.allSettled(
					Array.from({ length: 20 }, () =>
						send(
							{
								params: { id: customer.id },
								body: {
									amount: -500,
									currency: Currency.KES,
									description: "Correction",
								},
								context,
							},
							`debit-${round}`,
						),
					),
				);
				for (const result of results) {
					outcomes.push(
						result.status === "fulfilled"
							? result.value
							: { status: 0, code: "REJECTED" },
					);
				}
			}

			const counts: Record<string, number> = {};
			for (const { status, code } of outcomes) {
				const label = `${status}:${code}`;
				counts[label] = (counts[label] ?? 0) + 1;
			}
			expect(
				Object.keys(counts).filter(
					(label) =>
						label !== "409:CUSTOMER_BALANCE_INSUFFICIENT" &&
						label !== "409:IDEMPOTENCY_IN_PROGRESS",
				),
				JSON.stringify(counts),
			).toEqual([]);
		}, 120_000);
	},
);
