import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createSubscription } from "@/core/api/routes/subscriptions/index";
import type { SubscriptionResponse } from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: every limiter is the same passthrough middleware, which is all the routes call.
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"billing routes on a test clock (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			// SAFETY: the route reads only these fields; a full PaymentContext needs queues and Redis.
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "route-clock-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		let seq = 0;
		const seedPrice = async () => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedCustomer = (testClockId?: string) => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `route-clock-${Date.now()}-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				test_clock_id: testClockId,
			});
		};

		const subscribe = async (customerId: string, priceId: string) => {
			// SAFETY: the endpoint tree erases Better Call's endpoint type; direct calls restore only its
			// call shape, and `asResponse: true` makes it return a Response.
			const response = (await (
				createSubscription(rateLimiters) as unknown as DirectEndpoint
			)({
				method: "POST",
				body: {
					customer_id: customerId,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				},
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			return (await response.json()) as SubscriptionResponse;
		};

		test("a clocked customer's subscription starts at the clock's frozen time", async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "route clock",
				frozen_time: new Date("2030-01-31T00:00:00Z"),
			});
			const customer = await seedCustomer(clock.id);
			const price = await seedPrice();

			const subscription = await subscribe(customer.id, price.id);

			expect(subscription.current_period_start).toBe(
				Date.UTC(2030, 0, 31) / 1000,
			);
			expect(subscription.current_period_end).toBe(
				Date.UTC(2030, 1, 28) / 1000,
			);
		});

		test("a real-time customer's subscription starts now", async () => {
			const customer = await seedCustomer();
			const price = await seedPrice();
			const before = Math.floor(Date.now() / 1000);

			const subscription = await subscribe(customer.id, price.id);

			expect(subscription.current_period_start).toBeGreaterThanOrEqual(
				before - 1,
			);
			expect(subscription.current_period_start).toBeLessThanOrEqual(
				Math.ceil(Date.now() / 1000) + 1,
			);
		});
	},
);
