import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	BillingInterval,
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	Price,
	Product,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { discountCreateRequestSchema } from "@/core/schemas";
import { tunnelEventsToken } from "@/core/security";
import type { PaymentContext } from "@/core/types/context";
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
const BASE_URL = "http://localhost:3000";
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const EAT = "Africa/Nairobi";
const NEW_YORK = "America/New_York";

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
	"billing time zone (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let context: PaymentContext;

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
				appName: "billing-time-zone",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
			});
			context = await senly.$context;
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

		// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
		const request = async <T>(
			method: string,
			path: string,
			body?: unknown,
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

		// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
		const created = async <T>(path: string, body: unknown): Promise<T> => {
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
			extra: { discount_id?: string } = {},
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

		const eventsOf = async (type: string, objectId: string) => {
			const { rows } = await database.pool.query<{
				data: { subscription?: Subscription };
			}>(
				`select data from events where type = $1 and object_id = $2 order by created_at, id`,
				[type, objectId.replace(/^[a-z_]+?_(?=[0-9a-f]{8}-)/, "")],
			);
			return rows.map((row) => row.data);
		};

		describe("subscriptions on a test clock", () => {
			it("renews a 31 Jan 00:30 EAT subscription on 28 Feb, 31 Mar and 30 Apr", async () => {
				const clock = await newClock("2027-01-30T21:30:00Z");
				const customer = await newCustomer(clock.id, EAT);
				const price = await newPrice(BillingInterval.MONTH);

				const subscription = await subscribe(customer.id, price.id);
				expect(subscription).toMatchObject({
					billing_time_zone: EAT,
					billing_cycle_anchor: unix("2027-01-30T21:30:00Z"),
				});
				expect(periodOf(subscription)).toEqual({
					start: "2027-01-30T21:30:00.000Z",
					end: "2027-02-27T21:30:00.000Z",
				});

				const ends: (string | null)[] = [];
				for (const to of [
					"2027-02-27T22:00:00Z",
					"2027-03-30T22:00:00Z",
					"2027-04-29T22:00:00Z",
				]) {
					await advance(clock.id, to);
					const renewed = await getSubscription(subscription.id);
					expect(renewed.billing_cycle_anchor).toBe(
						subscription.billing_cycle_anchor,
					);
					ends.push(periodOf(renewed).end);
				}
				expect(ends).toEqual([
					"2027-03-30T21:30:00.000Z",
					"2027-04-29T21:30:00.000Z",
					"2027-05-30T21:30:00.000Z",
				]);
			}, 180_000);

			it("renews a New York 14 Feb 02:30 subscription at 03:30 on 14 Mar and back at 02:30 on 14 Apr", async () => {
				const clock = await newClock("2027-02-14T07:30:00Z");
				const customer = await newCustomer(clock.id, NEW_YORK);
				const price = await newPrice(BillingInterval.MONTH);

				const subscription = await subscribe(customer.id, price.id);
				expect(subscription.billing_time_zone).toBe(NEW_YORK);
				expect(periodOf(subscription).end).toBe("2027-03-14T07:30:00.000Z");

				await advance(clock.id, "2027-03-14T08:00:00Z");
				const march = await getSubscription(subscription.id);
				expect(periodOf(march)).toEqual({
					start: "2027-03-14T07:30:00.000Z",
					end: "2027-04-14T06:30:00.000Z",
				});

				await advance(clock.id, "2027-04-14T07:00:00Z");
				const april = await getSubscription(subscription.id);
				expect(periodOf(april)).toEqual({
					start: "2027-04-14T06:30:00.000Z",
					end: "2027-05-14T06:30:00.000Z",
				});
			}, 180_000);

			it("makes a daily New York period 23 hours long across the 14 Mar 2027 clock change", async () => {
				const clock = await newClock("2027-03-13T17:00:00Z");
				const customer = await newCustomer(clock.id, NEW_YORK);
				const price = await newPrice(BillingInterval.DAY);

				const subscription = await subscribe(customer.id, price.id);
				expect(periodOf(subscription).end).toBe("2027-03-14T16:00:00.000Z");

				await advance(clock.id, "2027-03-14T16:30:00Z");
				const next = await getSubscription(subscription.id);
				expect(periodOf(next)).toEqual({
					start: "2027-03-14T16:00:00.000Z",
					end: "2027-03-15T16:00:00.000Z",
				});
			}, 180_000);

			it("ends a trial N local days after it starts", async () => {
				const clock = await newClock("2027-03-01T17:00:00Z");
				const customer = await newCustomer(clock.id, NEW_YORK);
				const price = await newPrice(BillingInterval.MONTH, {
					trial_period_days: 14,
				});

				const subscription = await subscribe(customer.id, price.id);

				expect(subscription.status).toBe("TRIALING");
				expect(iso(subscription.trial_end)).toBe("2027-03-15T16:00:00.000Z");
				expect(subscription.billing_cycle_anchor).toBe(subscription.trial_end);
			}, 120_000);

			it("uses the customer's zone, then the configured zone, then Africa/Nairobi", async () => {
				const clock = await newClock("2027-01-30T21:30:00Z");
				const price = await newPrice(BillingInterval.MONTH);
				const withZone = await newCustomer(clock.id, NEW_YORK);
				const withoutZone = await newCustomer(clock.id, undefined);

				expect(withoutZone.time_zone).toBeNull();
				expect((await subscribe(withZone.id, price.id)).billing_time_zone).toBe(
					NEW_YORK,
				);
				expect(
					(await subscribe(withoutZone.id, price.id)).billing_time_zone,
				).toBe(EAT);
			}, 120_000);

			it("leaves existing subscriptions alone when the customer's zone changes", async () => {
				const clock = await newClock("2027-02-14T07:30:00Z");
				const customer = await newCustomer(clock.id, NEW_YORK);
				const price = await newPrice(BillingInterval.MONTH);
				const existing = await subscribe(customer.id, price.id);

				const edited = await request<Customer>(
					"PUT",
					`/customers/${customer.id}`,
					{
						time_zone: "Europe/London",
					},
				);
				expect(edited.json.time_zone).toBe("Europe/London");

				const after = await getSubscription(existing.id);
				expect(after.billing_time_zone).toBe(NEW_YORK);
				expect(periodOf(after)).toEqual(periodOf(existing));

				await advance(clock.id, "2027-03-14T08:00:00Z");
				const renewed = await getSubscription(existing.id);
				expect(renewed.billing_time_zone).toBe(NEW_YORK);
				expect(periodOf(renewed).end).toBe("2027-04-14T06:30:00.000Z");

				const later = await subscribe(customer.id, price.id);
				expect(later.billing_time_zone).toBe("Europe/London");
			}, 180_000);

			it("carries billing_time_zone and billing_cycle_anchor in responses and events", async () => {
				const clock = await newClock("2027-01-30T21:30:00Z");
				const customer = await newCustomer(clock.id, EAT);
				const price = await newPrice(BillingInterval.MONTH);
				const subscription = await subscribe(customer.id, price.id);

				const listed = await request<{ data: Subscription[] }>(
					"GET",
					`/subscriptions?customer_id=${customer.id}`,
				);
				expect(listed.json.data[0]).toMatchObject({
					billing_time_zone: EAT,
					billing_cycle_anchor: subscription.billing_cycle_anchor,
				});

				await advance(clock.id, "2027-02-27T22:00:00Z");
				const updates = await eventsOf("subscription.updated", subscription.id);
				expect(updates.length).toBeGreaterThan(0);
				for (const event of updates) {
					expect(event.subscription).toMatchObject({
						billing_time_zone: EAT,
						billing_cycle_anchor: subscription.billing_cycle_anchor,
					});
				}
				const createdEvents = await eventsOf(
					"subscription.created",
					subscription.id,
				);
				expect(createdEvents[0]?.subscription).toMatchObject({
					billing_time_zone: EAT,
					billing_cycle_anchor: subscription.billing_cycle_anchor,
				});
			}, 180_000);

			it("ends a one-month repeating discount at the zone's month, not the UTC month", async () => {
				const clock = await newClock("2027-01-30T21:30:00Z");
				const customer = await newCustomer(clock.id, EAT);
				const price = await newPrice(BillingInterval.MONTH, {
					unit_amount: 10_000,
				});
				const discount = await context.internalAdapter.createDiscount(
					discountCreateRequestSchema.parse({
						code: `ZONE${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
						type: Discount.PERCENTAGE,
						percent_off: 50,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						duration: DiscountDuration.REPEATING,
						duration_in_months: 1,
						max_uses_per_customer: 10,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					}),
				);
				const subscription = await subscribe(customer.id, price.id, {
					discount_id: discount.id,
				});

				await advance(clock.id, "2027-02-27T22:00:00Z");

				const invoices = await request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${subscription.id}&limit=100`,
				);
				const byStart = [...invoices.json.data].sort(
					(a, b) => (a.period.start ?? 0) - (b.period.start ?? 0),
				);
				expect(byStart.map((invoice) => invoice.total)).toEqual([
					5_000, 10_000,
				]);
			}, 180_000);
		});

		describe("customer routes", () => {
			it("stores the canonical name of a case-variant zone", async () => {
				const customer = await newCustomer(undefined, "africa/nairobi");

				expect(customer.time_zone).toBe(EAT);
				const read = await request<Customer>(
					"GET",
					`/customers/${customer.id}`,
				);
				expect(read.json.time_zone).toBe(EAT);
			});

			it("refuses a UTC offset on create with INVALID_TIME_ZONE", async () => {
				const result = await request<{
					error: { code: string; status: number };
				}>("POST", "/customers", {
					email: `offset-${crypto.randomUUID().slice(0, 8)}@example.com`,
					first_name: "Achieng",
					phone_number: "+254700000999",
					time_zone: "+03:00",
				});

				expect(result.status).toBe(400);
				expect(result.json.error).toMatchObject({
					code: "INVALID_TIME_ZONE",
					status: 400,
				});
			});

			it("refuses a UTC offset and an unknown name on update and keeps the stored zone", async () => {
				const customer = await newCustomer(undefined, NEW_YORK);

				for (const bad of ["+03:00", "Nowhere/Land"]) {
					const result = await request<{ error: { code: string } }>(
						"PUT",
						`/customers/${customer.id}`,
						{ time_zone: bad },
					);
					expect(result.status).toBe(400);
					expect(result.json.error.code).toBe("INVALID_TIME_ZONE");
				}
				const read = await request<Customer>(
					"GET",
					`/customers/${customer.id}`,
				);
				expect(read.json.time_zone).toBe(NEW_YORK);
			});

			it("clears the zone with PUT null and leaves it when time_zone is omitted", async () => {
				const customer = await newCustomer(undefined, NEW_YORK);

				const renamed = await request<Customer>(
					"PUT",
					`/customers/${customer.id}`,
					{
						first_name: "Njeri",
					},
				);
				expect(renamed.json.time_zone).toBe(NEW_YORK);

				const cleared = await request<Customer>(
					"PUT",
					`/customers/${customer.id}`,
					{
						time_zone: null,
					},
				);
				expect(cleared.status).toBe(200);
				expect(cleared.json.time_zone).toBeNull();
				const read = await request<Customer>(
					"GET",
					`/customers/${customer.id}`,
				);
				expect(read.json.time_zone).toBeNull();
			});
		});
	},
);
