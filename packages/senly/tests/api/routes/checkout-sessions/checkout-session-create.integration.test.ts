import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { BenefitType, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { toPaymentEndpoints } from "@/core/api/payment-endpoints";
import { createCheckoutSession } from "@/core/api/routes/checkout-sessions/index";
import type { CheckoutSessionResponse } from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type CheckoutSessionBody = {
	mode: "PAYMENT" | "SUBSCRIPTION";
	customer_id: string;
	success_url: string;
	cancel_url: string;
	line_items: Array<{ price_id: string; quantity: number }>;
};

const expectApiError = async <T>(operation: () => Promise<T>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) throw new Error("Expected ApiError");
		return cause;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)(
	"checkout session create (real PostgreSQL)",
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
				requestId: "checkout-create-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createCheckoutSessionRoute = createCheckoutSession(
			rateLimiters,
		) as DirectEndpoint;

		const createOverHttp = async (body: CheckoutSessionBody) => {
			// SAFETY: asResponse: true always resolves to a Web Response.
			const response = (await createCheckoutSessionRoute({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: successful POST /checkout/sessions returns a CheckoutSessionResponse JSON body.
			return (await response.json()) as CheckoutSessionResponse;
		};

		let seq = 0;
		const seed = async (
			type: typeof Price.ONE_TIME | typeof Price.RECURRING,
		) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `checkout-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Course ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const cadence =
				type === Price.RECURRING
					? { billing_interval: "MONTH", billing_interval_count: 1 }
					: {};
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type,
					...cadence,
				}),
			);
			return { customer, product, price };
		};

		const bodyFor = (
			mode: "PAYMENT" | "SUBSCRIPTION",
			customerId: string,
			priceId: string,
		) => ({
			mode,
			customer_id: customerId,
			success_url: "/billing/success",
			cancel_url: "/billing/cancel",
			line_items: [{ price_id: priceId, quantity: 1 }],
		});

		test("a PAYMENT session refuses a recurring price", async () => {
			const { customer, price } = await seed(Price.RECURRING);
			const error = await expectApiError(() =>
				createOverHttp(bodyFor("PAYMENT", customer.id, price.id)),
			);
			expect(error.errorCode).toBe("PRICE_TYPE_MISMATCH");
			expect(error.statusCode).toBe(400);
		});

		test("a SUBSCRIPTION session refuses a one-time price", async () => {
			const { customer, price } = await seed(Price.ONE_TIME);
			const error = await expectApiError(() =>
				createOverHttp(bodyFor("SUBSCRIPTION", customer.id, price.id)),
			);
			expect(error.errorCode).toBe("PRICE_TYPE_MISMATCH");
			expect(error.statusCode).toBe(400);
		});

		test("a SUBSCRIPTION session refuses a price listed twice with 409", async () => {
			const { customer, price } = await seed(Price.RECURRING);
			const error = await expectApiError(() =>
				createOverHttp({
					...bodyFor("SUBSCRIPTION", customer.id, price.id),
					line_items: [
						{ price_id: price.id, quantity: 1 },
						{ price_id: price.id, quantity: 2 },
					],
				}),
			);
			expect(error.errorCode).toBe("SUBSCRIPTION_ITEM_DUPLICATE_PRICE");
			expect(error.statusCode).toBe(409);
			expect(error.context).toMatchObject({
				param: "line_items",
				price_id: price.id,
			});
		});

		test("a PAYMENT session keeps the product's benefit ids out of its metadata", async () => {
			const { customer, product, price } = await seed(Price.ONE_TIME);
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Course access ${Date.now()}`,
				slug: `course-access-${Date.now()}`,
				properties: {},
			});
			await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);

			const session = await createOverHttp(
				bodyFor("PAYMENT", customer.id, price.id),
			);

			expect(session.metadata).toEqual({});
		});

		test("a callable create reads the key from headers and replays by it", async () => {
			const api = toPaymentEndpoints(
				{
					checkout: {
						sessions: { create: createCheckoutSession(rateLimiters) },
					},
				},
				context,
			);
			const { customer, price } = await seed(Price.ONE_TIME);
			const call = {
				body: bodyFor("PAYMENT", customer.id, price.id),
				headers: new Headers({ "idempotency-key": `studio-${randomUUID()}` }),
			};

			// SAFETY: checkout.sessions.create without asResponse returns CheckoutSessionResponse.
			const first = (await api.checkout.sessions.create(
				call,
			)) as CheckoutSessionResponse;
			// SAFETY: replayed checkout.sessions.create without asResponse returns CheckoutSessionResponse.
			const replay = (await api.checkout.sessions.create(
				call,
			)) as CheckoutSessionResponse;

			expect(first.id).toMatch(/^cs_/);
			expect(replay.id).toBe(first.id);
		});

		test("a callable create still reads the key from a passed request", async () => {
			const api = toPaymentEndpoints(
				{
					checkout: {
						sessions: { create: createCheckoutSession(rateLimiters) },
					},
				},
				context,
			);
			const { customer, price } = await seed(Price.ONE_TIME);

			// SAFETY: checkout.sessions.create without asResponse returns CheckoutSessionResponse.
			const session = (await api.checkout.sessions.create({
				body: bodyFor("PAYMENT", customer.id, price.id),
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": `request-${randomUUID()}` },
				}),
			})) as CheckoutSessionResponse;

			expect(session.id).toMatch(/^cs_/);
		});
	},
);
