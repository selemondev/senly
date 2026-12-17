import { ApiError, EndpointError } from "@senly/errors";
import { CheckoutSessionMode, Currency, Price, Product } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { createCheckoutSession } from "@/core/api/routes/checkout-sessions/index";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

const send = async (
	endpoint: DirectEndpoint,
	input: DirectEndpointInput,
	key: string,
) => {
	try {
		// SAFETY: passing asResponse: true makes the better-call endpoint resolve to a Response.
		const response = (await endpoint({
			...input,
			request: new Request("https://merchant.example.com/checkout/sessions", {
				method: "POST",
				headers: { "idempotency-key": key },
			}),
			asResponse: true,
		})) as Response;
		// SAFETY: the route answers JSON in both the success and the error shape.
		const body = (await response.json()) as {
			customer_email?: string;
			error?: { code?: string };
		};
		return {
			status: response.status,
			code: body.error?.code ?? null,
			customer_email: body.customer_email ?? null,
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				status: Number(cause.statusCode),
				code: cause.errorCode,
				customer_email: null,
			};
		}
		const answered = errorResponse(cause, "req_checkout_email_scope");
		return {
			status: answered.status,
			code: answered.body.error.code,
			customer_email: null,
		};
	}
};

describe.skipIf(skip !== null)(
	"checkout session create with a long customer email (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "checkout-email-scope-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		});

		test.each([
			[
				91,
				"achieng.otieno.accounts.payable@procurement-office.kenyatta-national-hospital.example.co.ke",
			],
			[
				254,
				`${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(55)}.co.ke`,
			],
		])(
			"a checkout session for a valid %i-character customer email is created with status 201",
			async (length, email) => {
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: "Annual course",
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: 30_000,
						currency: Currency.KES,
						type: Price.ONE_TIME,
					}),
				);

				// SAFETY: better-call endpoints accept DirectEndpointInput at runtime.
				const endpoint = createCheckoutSession(rateLimiters) as DirectEndpoint;
				const outcome = await send(
					endpoint,
					{
						body: {
							mode: CheckoutSessionMode.PAYMENT,
							customer_email: email,
							success_url: "/billing/success",
							cancel_url: "/billing/cancel",
							line_items: [{ price_id: price.id, quantity: 1 }],
						},
						context,
					},
					`checkout-long-email-${length}`,
				);

				expect({ length: email.length, outcome }).toEqual({
					length,
					outcome: { status: 201, code: null, customer_email: email },
				});
			},
			60_000,
		);
	},
);
