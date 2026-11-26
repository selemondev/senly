import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { validateLicenseKey } from "@/core/api/routes/license-keys/index";
import { createMeterEvent } from "@/core/api/routes/meters/index";
import { createSubscription } from "@/core/api/routes/subscriptions/index";
import type {
	LicenseKeyValidateResponse,
	SubscriptionResponse,
	UsageEventResponse,
} from "@/core/schemas";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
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
	validate: passthrough,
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
				options: { version: "2026-11-26" },
				version: "2026-11-26",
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

		const post = async <T>(
			endpoint: unknown,
			body: Record<string, unknown>,
		) => {
			// SAFETY: the endpoint tree erases Better Call's endpoint type; direct calls restore only its
			// call shape, and `asResponse: true` makes it return a Response.
			const response = (await (endpoint as DirectEndpoint)({
				method: "POST",
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			return (await response.json()) as T;
		};

		const subscribe = (customerId: string, priceId: string) =>
			post<SubscriptionResponse>(createSubscription(rateLimiters), {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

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

		test("a meter event without a timestamp lands in a clocked customer's current period", async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "meter clock",
				frozen_time: new Date("2030-01-31T00:00:00Z"),
			});
			const customer = await kit.internalAdapter.createCustomer({
				email: `route-clock-meter-${randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: "+254700000901",
				external_id: `user_${randomUUID()}`,
				test_clock_id: clock.id,
			});
			const key = randomUUID().replaceAll("-", "");
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${key}`,
					slug: `calls_${key}`,
					event_name: `calls.${key}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Metered ${key}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					meter_id: meter.id,
					unit_amount: 100,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			await subscribe(customer.id, price.id);

			const event = await post<UsageEventResponse>(
				createMeterEvent(rateLimiters),
				{
					external_customer_id: customer.external_id,
					event_name: meter.event_name,
					properties: { quantity: 3 },
					idempotency_key: key,
				},
			);

			expect(event.timestamp).toBe(Date.UTC(2030, 0, 31) / 1000);
		});

		test("license key expiry is compared in the customer's clock", async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "license clock",
				frozen_time: new Date("2030-01-31T00:00:00Z"),
			});
			const customer = await seedCustomer(clock.id);
			const benefit = await kit.internalAdapter.createBenefit({
				type: "LICENSE_KEYS",
				name: "Licence",
				slug: `licence-${randomUUID()}`,
				properties: {},
			});
			const grant = await kit.internalAdapter.createBenefitGrant({
				benefit_id: benefit.id,
				customer_id: customer.id,
				properties: {},
			});
			const key = `LIC-${randomUUID()}`;
			await kit.internalAdapter.createLicenseKey({
				benefit_grant_id: grant.id,
				customer_id: customer.id,
				key,
				display_key: "LIC-****",
				expires_at: new Date("2029-12-31T00:00:00Z"),
			});

			const validation = await post<LicenseKeyValidateResponse>(
				validateLicenseKey(rateLimiters),
				{ key },
			);

			expect(validation).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_EXPIRED",
			});
		});
	},
);
