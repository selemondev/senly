import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	BillingInterval,
	CollectionMethod,
	Currency,
	Price,
	Product,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
import type { JsonValue } from "@/core/utils/metadata";

const BASE_URL = "http://localhost:3000";
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const EAT = "Africa/Nairobi";

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

type Subscription = {
	id: string;
	customer_id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	billing_cycle_anchor: number | null;
	billing_time_zone: string;
	trial_end: number | null;
};
type Customer = { id: string; time_zone: string | null };
type Invoice = {
	id: string;
	total: number;
	subtotal: number;
	period: { start: number | null; end: number | null };
};
type Result<T> = { status: number; json: T };

const unix = (iso: string) => Date.parse(iso) / 1000;
const iso = (seconds: number | null) =>
	seconds === null ? null : new Date(seconds * 1000).toISOString();

describe.skipIf(unavailable !== null)(
	"billing cycle anchor on create (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();
			senly = createSenly<SenlyOptions>({
				appName: "billing-cycle-anchor",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
			});
		}, 120_000);

		afterAll(async () => {
			await senly?.close();
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const request = async <T = Record<string, JsonValue>>(
			method: string,
			path: string,
			body?: Record<string, JsonValue>,
		): Promise<Result<T>> => {
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			const text = await response.text();
			// SAFETY: callers name the response shape of the route they call.
			return {
				status: response.status,
				json: (text ? JSON.parse(text) : null) as T,
			};
		};

		const created = async <T>(
			path: string,
			body: Record<string, JsonValue>,
		): Promise<T> => {
			const result = await request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		let seq = 0;
		const newClock = async (at: string) =>
			created<{ id: string }>("/test_clocks", {
				name: `zone ${(seq += 1)}`,
				frozen_time: unix(at),
			});

		const newCustomer = (
			clockId: string | undefined,
			timeZone: string | undefined,
		) => {
			seq += 1;
			return created<Customer>("/customers", {
				email: `zone-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				...(clockId && { test_clock_id: clockId }),
				...(timeZone && { time_zone: timeZone }),
			});
		};

		const newPrice = async (
			interval: BillingInterval,
			extra: { trial_period_days?: number; unit_amount?: number } = {},
		) => {
			const product = await created<{ id: string }>("/products", {
				name: `Zone plan ${(seq += 1)}-${crypto.randomUUID().slice(0, 6)}`,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: extra.unit_amount ?? 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: interval,
				billing_interval_count: 1,
				...(extra.trial_period_days !== undefined && {
					trial_period_days: extra.trial_period_days,
				}),
			});
		};

		const subscribe = (
			customerId: string,
			priceId: string,
			extra: Record<string, JsonValue> = {},
		) =>
			created<Subscription>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				...extra,
			});

		const getSubscription = async (id: string) => {
			const result = await request<Subscription>("GET", `/subscriptions/${id}`);
			expect(result.status).toBe(200);
			return result.json;
		};

		const advance = async (clockId: string, to: string) => {
			await senly.testClocks.advanceAndWait(clockId, {
				to: unix(to),
				timeoutMs: 60_000,
			});
		};

		const periodOf = (subscription: Subscription) => ({
			start: iso(subscription.current_period_start),
			end: iso(subscription.current_period_end),
		});

		const invoiceTotals = async (subscriptionId: string) => {
			const invoices = await request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			return [...invoices.json.data]
				.sort((a, b) => (a.period.start ?? 0) - (b.period.start ?? 0))
				.map((invoice) => ({
					start: iso(invoice.period.start),
					end: iso(invoice.period.end),
					total: invoice.total,
				}));
		};

		it("bills a prorated stub from the 10th, then the full amount on the 25th", async () => {
			const clock = await newClock("2027-03-10T09:00:00Z");
			const customer = await newCustomer(clock.id, EAT);
			const price = await newPrice(BillingInterval.MONTH);

			const subscription = await subscribe(customer.id, price.id, {
				billing_cycle_anchor_config: { day_of_month: 25 },
			});
			expect(subscription.billing_cycle_anchor).toBe(
				unix("2027-03-25T09:00:00Z"),
			);
			expect(periodOf(subscription)).toEqual({
				start: "2027-03-10T09:00:00.000Z",
				end: "2027-03-25T09:00:00.000Z",
			});

			await advance(clock.id, "2027-03-25T09:30:00Z");
			await advance(clock.id, "2027-04-25T09:30:00Z");
			expect(periodOf(await getSubscription(subscription.id))).toEqual({
				start: "2027-04-25T09:00:00.000Z",
				end: "2027-05-25T09:00:00.000Z",
			});
			expect(await invoiceTotals(subscription.id)).toEqual([
				{
					start: "2027-03-10T09:00:00.000Z",
					end: "2027-03-25T09:00:00.000Z",
					total: 5_357,
				},
				{
					start: "2027-03-25T09:00:00.000Z",
					end: "2027-04-25T09:00:00.000Z",
					total: 10_000,
				},
				{
					start: "2027-04-25T09:00:00.000Z",
					end: "2027-05-25T09:00:00.000Z",
					total: 10_000,
				},
			]);
		}, 180_000);

		it("makes the stub free with proration_behavior NONE", async () => {
			const clock = await newClock("2027-03-10T09:00:00Z");
			const customer = await newCustomer(clock.id, EAT);
			const price = await newPrice(BillingInterval.MONTH);

			const subscription = await subscribe(customer.id, price.id, {
				billing_cycle_anchor: unix("2027-03-25T09:00:00Z"),
				proration_behavior: "NONE",
			});
			expect(subscription.billing_cycle_anchor).toBe(
				unix("2027-03-25T09:00:00Z"),
			);
			expect(iso(subscription.current_period_end)).toBe(
				"2027-03-25T09:00:00.000Z",
			);

			await advance(clock.id, "2027-03-25T09:30:00Z");
			expect(
				(await invoiceTotals(subscription.id)).map((invoice) => invoice.total),
			).toEqual([0, 10_000]);
		}, 180_000);

		it("prorates from trial end to the chosen day, then bills on that day", async () => {
			const clock = await newClock("2027-03-01T09:00:00Z");
			const customer = await newCustomer(clock.id, EAT);
			const price = await newPrice(BillingInterval.MONTH);

			const subscription = await subscribe(customer.id, price.id, {
				trial_period_days: 9,
				billing_cycle_anchor_config: { day_of_month: 25 },
			});
			expect(subscription.status).toBe("TRIALING");
			expect(iso(subscription.trial_end)).toBe("2027-03-10T09:00:00.000Z");
			expect(subscription.current_period_end).toBe(subscription.trial_end);
			expect(subscription.billing_cycle_anchor).toBe(
				unix("2027-03-25T09:00:00Z"),
			);

			await advance(clock.id, "2027-03-10T09:30:00Z");
			expect(periodOf(await getSubscription(subscription.id))).toEqual({
				start: "2027-03-10T09:00:00.000Z",
				end: "2027-03-25T09:00:00.000Z",
			});
			await advance(clock.id, "2027-03-25T09:30:00Z");
			expect(await invoiceTotals(subscription.id)).toEqual([
				{
					start: "2027-03-10T09:00:00.000Z",
					end: "2027-03-25T09:00:00.000Z",
					total: 5_357,
				},
				{
					start: "2027-03-25T09:00:00.000Z",
					end: "2027-04-25T09:00:00.000Z",
					total: 10_000,
				},
			]);
		}, 180_000);

		it("refuses an anchor more than one billing interval away", async () => {
			const clock = await newClock("2027-03-10T09:00:00Z");
			const customer = await newCustomer(clock.id, EAT);
			const price = await newPrice(BillingInterval.MONTH);

			const refused = await request<{
				error: { code: string; param?: string };
			}>("POST", "/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				billing_cycle_anchor: unix("2027-04-11T09:00:00Z"),
			});
			expect(refused.status).toBe(400);
			expect(refused.json.error).toMatchObject({
				code: "VALIDATION_ERROR",
				param: "billing_cycle_anchor",
			});
		}, 120_000);
	},
);
