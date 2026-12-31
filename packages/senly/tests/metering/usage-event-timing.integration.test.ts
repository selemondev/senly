import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	BillingInterval,
	CollectionMethod,
	Currency,
	EventsEnum,
	Price,
	Product,
} from "@senly/shared";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import type {
	ApiResult,
	CustomerResponse,
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

import {
	createClockBillingApp,
	clockProviders,
} from "../subscriptions/clock-prompts";
import { createMeteringKit, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const BASE_URL = "https://merchant.example";

type ErrorBody = {
	error: { code: string; type: string; message: string; param?: string };
};
type MeterEvent = { id: string; properties: { quantity: number } };
type Subscription = { id: string; items: { id: string }[] };
type UsageRecord = { id: string; recorded_at: number };
type UsageAlert = { id: string };
type ThresholdPayload = {
	usage_alert: { id: string };
	threshold: { type: string; value: number };
	period_start: number;
};

type UsageAlertBody = {
	customer_id: string;
	meter_id: string;
	limit: number;
	thresholds: Array<{ type: string; value: number }>;
	channels: string[];
};

interface GraceApp {
	// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
	request: <T = JsonObject>(
		method: string,
		path: string,
		body?: unknown,
	) => Promise<ApiResult<T>>;
	advance: (clockId: string, to: Date) => Promise<void>;
	database: TestDatabase;
	options: (minutes: number) => SenlyOptions;
	teardown: () => Promise<void>;
}

const ENV = {
	NODE_ENV: "development",
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string>;

const createGraceApp = async (minutes: number): Promise<GraceApp> => {
	const saved: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(ENV)) {
		saved[key] = process.env[key];
		process.env[key] = value;
	}
	delete process.env.SENLY_STUDIO;
	const database: TestDatabase = await createTestDatabase();
	const redis: TestRedis = await createTestRedis();
	const client = new Redis({
		host: redis.host,
		port: redis.port,
		lazyConnect: true,
		maxRetriesPerRequest: null,
	});
	await client.connect();
	resetRedis();
	const options = (finalizationGraceMinutes: number): SenlyOptions => ({
		appName: "usage-event-timing",
		baseURL: BASE_URL,
		version: DEFAULT_VERSION,
		database: () => database.adapter,
		redis: ioRedisAdapter({ client }),
		testClocks: true,
		providers: clockProviders(),
		metering: { finalizationGraceMinutes },
	});
	const senly = createSenly<SenlyOptions>(options(minutes));
	await senly.$context;
	// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
	const request = async <T = JsonObject>(
		method: string,
		path: string,
		body?: unknown,
	): Promise<ApiResult<T>> => {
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
		const contentType = response.headers.get("content-type");
		const text = contentType?.includes("json") ? await response.text() : "";
		// SAFETY: callers name the response shape of the route they call.
		return {
			status: response.status,
			json: (text ? JSON.parse(text) : null) as T,
			contentType,
		};
	};
	return {
		request,
		database,
		options,
		advance: async (clockId, to) => {
			await senly.testClocks.advanceAndWait(clockId, {
				to: Math.floor(to.getTime() / 1000),
				timeoutMs: 60_000,
			});
		},
		teardown: async () => {
			await senly.close();
			resetRedis();
			client.disconnect();
			await redis.teardown();
			await database.teardown();
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		},
	};
};

interface Requester {
	// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
	request: <T = JsonObject>(
		method: string,
		path: string,
		body?: unknown,
	) => Promise<ApiResult<T>>;
}

const makeFlows = (api: Requester) => {
	let phone = 254709200000;
	// STRUCTURAL: forwards arbitrary JSON POST bodies to api.request.
	const created = async <T>(path: string, body: unknown): Promise<T> => {
		const result = await api.request<T>("POST", path, body);
		expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
			result.status,
		);
		return result.json;
	};
	const makeClock = async (at: Date) => {
		const clock = await created<{ id: string }>("/test_clocks", {
			name: `timing ${crypto.randomUUID().slice(0, 6)}`,
			frozen_time: Math.floor(at.getTime() / 1000),
		});
		return clock.id;
	};
	const makeCustomer = async (clockId: string, timeZone?: string) => {
		phone += 1;
		const externalId = `timing_${crypto.randomUUID().slice(0, 8)}`;
		const customer = await created<CustomerResponse>("/customers", {
			email: `${externalId}@example.com`,
			first_name: "Njeri",
			phone_number: `+${phone}`,
			external_id: externalId,
			test_clock_id: clockId,
			...(timeZone && { time_zone: timeZone }),
		});
		return { id: customer.id, externalId };
	};
	const proPrice = async () => {
		const product = await created<{ id: string }>("/products", {
			name: `Pro ${crypto.randomUUID().slice(0, 8)}`,
			type: Product.SERVICE,
		});
		return created<{ id: string }>("/prices", {
			product_id: product.id,
			unit_amount: 1500,
			currency: Currency.KES,
			type: Price.RECURRING,
			billing_interval: BillingInterval.MONTH,
			billing_interval_count: 1,
		});
	};
	return {
		created,
		makeClock,
		makeCustomer,
		proPrice,
	};
};

const eventBody = (
	customer: { externalId: string },
	meter: { event_name: string },
	quantity: number,
	extra: { idempotency_key?: string; timestamp?: string } = {},
) => ({
	external_customer_id: customer.externalId,
	event_name: meter.event_name,
	properties: { quantity },
	idempotency_key: extra.idempotency_key ?? `timing-${uuidv7()}`,
	...(extra.timestamp && { timestamp: extra.timestamp }),
});

describe.skipIf(unavailable !== null)(
	"duplicate, late and early usage events (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let flows: ReturnType<typeof makeFlows>;

		beforeAll(async () => {
			app = await createClockBillingApp();
			seeds = createMeteringKit(app.database);
			flows = makeFlows(app);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const forceActive = (subscriptionId: string) =>
			app.database.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[stripPrefix(subscriptionId)],
			);

		const meteredSubscription = async (
			options: { cancelAtPeriodEnd?: boolean } = {},
		) => {
			const clockId = await flows.makeClock(START);
			const customer = await flows.makeCustomer(clockId);
			const meter = await seeds.seedMeter();
			const metered = await seeds.seedMeteredPrice(meter.id, 5);
			const pro = await flows.proPrice();
			const subscription = await flows.created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [
					{ price_id: pro.id, quantity: 1 },
					{ price_id: metered.id, quantity: 1 },
				],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 30,
				...(options.cancelAtPeriodEnd && { cancel_at_period_end: true }),
			});
			await forceActive(subscription.id);
			return { clockId, customer, meter, subscription };
		};

		type Metered = Awaited<ReturnType<typeof meteredSubscription>>;

		const sendEvent = (
			scenario: Pick<Metered, "customer" | "meter">,
			quantity: number,
			extra: { idempotency_key?: string; timestamp?: string } = {},
		) =>
			app.request<MeterEvent & ErrorBody>(
				"POST",
				"/meter_events",
				eventBody(scenario.customer, scenario.meter, quantity, extra),
			);

		const storedUnits = async (customerId: string, eventName: string) => {
			const { rows } = await app.database.pool.query<{
				events: number;
				units: number;
			}>(
				"select count(*)::int as events, coalesce(sum((properties->>'quantity')::int), 0)::int as units from usage_events where customer_id = $1 and name = $2 and canceled_at is null",
				[stripPrefix(customerId), eventName],
			);
			return rows[0];
		};

		const laterInvoices = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{
				id: string;
				subtotal: string;
			}>(
				"select id, subtotal from invoices where subscription_id = $1 order by created_at, id offset 1",
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row) => ({
				id: row.id,
				subtotal: Number(row.subtotal),
			}));
		};

		const meterLineTotal = async (invoiceId: string) => {
			const { rows } = await app.database.pool.query<{ total: string }>(
				"select coalesce(sum(amount), 0) as total from invoice_line_items where invoice_id = $1 and meter_id is not null",
				[stripPrefix(invoiceId)],
			);
			return Number(rows[0]?.total);
		};

		const until = async <T>(
			read: () => Promise<T>,
			done: (value: T) => boolean,
		): Promise<T> => {
			return vi.waitFor(
				async () => {
					const value = await read();
					if (!done(value)) throw new Error("Still waiting");
					return value;
				},
				{ timeout: 60_000, interval: 250 },
			);
		};

		it("a meter event resent with the same key and a different quantity returns 422 and the total keeps the first quantity", async () => {
			const scenario = await meteredSubscription();
			const key = `dup-${uuidv7()}`;

			const first = await sendEvent(scenario, 100, { idempotency_key: key });
			const second = await sendEvent(scenario, 250, { idempotency_key: key });

			expect(first.status, JSON.stringify(first.json)).toBe(201);
			expect(second.status, JSON.stringify(second.json)).toBe(422);
			expect(
				await storedUnits(scenario.customer.id, scenario.meter.event_name),
			).toEqual({ events: 1, units: 100 });
		}, 120_000);

		it("100 calls dated 31 Jan 23:30 and sent at 1 Feb 00:30 appear on the invoice created at 01:00, KES 1,500 plus KES 500", async () => {
			const scenario = await meteredSubscription();
			await app.advance(scenario.clockId, new Date("2030-02-01T00:30:00Z"));

			const late = await sendEvent(scenario, 100, {
				timestamp: "2030-01-31T23:30:00Z",
			});
			await app.advance(scenario.clockId, new Date("2030-02-01T01:00:01Z"));
			const [renewal] = await until(
				() => laterInvoices(scenario.subscription.id),
				(rows) => rows.length >= 1,
			);

			expect(late.status, JSON.stringify(late.json)).toBe(201);
			if (!renewal) throw new Error("No renewal invoice");
			expect(renewal.subtotal).toBe(2_000);
			expect(await meterLineTotal(renewal.id)).toBe(500);
		}, 240_000);

		it("for a subscription that cancels at period end, 100 calls dated 31 Jan and sent at 1 Feb 00:30 are billed KES 500 on the final invoice", async () => {
			const scenario = await meteredSubscription({ cancelAtPeriodEnd: true });
			await app.advance(scenario.clockId, new Date("2030-02-01T00:30:00Z"));

			const late = await sendEvent(scenario, 100, {
				timestamp: "2030-01-31T23:30:00Z",
			});
			await app.advance(scenario.clockId, new Date("2030-02-01T02:00:00Z"));
			expect(late.status, JSON.stringify(late.json)).toBe(201);
			const invoices = await until(
				() => laterInvoices(scenario.subscription.id),
				(rows) => rows.length >= 1,
			);
			const billed = await Promise.all(
				invoices.map((invoice) => meterLineTotal(invoice.id)),
			);
			expect(billed.reduce((sum, amount) => sum + amount, 0)).toBe(500);
		}, 240_000);

		it("on a test clock a meter event dated 5 minutes after the clock's time is accepted, 6 minutes after is refused with 400, and one in the clock's past is accepted", async () => {
			const scenario = await meteredSubscription();
			await app.advance(scenario.clockId, new Date("2030-01-10T00:00:00Z"));

			const fiveAhead = await sendEvent(scenario, 1, {
				timestamp: "2030-01-10T00:05:00Z",
			});
			const sixAhead = await sendEvent(scenario, 1, {
				timestamp: "2030-01-10T00:06:00Z",
			});
			const behind = await sendEvent(scenario, 1, {
				timestamp: "2030-01-05T00:00:00Z",
			});

			expect(fiveAhead.status, JSON.stringify(fiveAhead.json)).toBe(201);
			expect(sixAhead.status, JSON.stringify(sixAhead.json)).toBe(400);
			expect(sixAhead.json.error.code).toBe("TIMESTAMP_IN_FUTURE");
			expect(behind.status, JSON.stringify(behind.json)).toBe(201);
		}, 240_000);

		describe("usage records", () => {
			const tieredSubscription = async (clockId: string, onItem = true) => {
				const customer = await flows.makeCustomer(clockId);
				const price = await seeds.seedTieredPrice();
				const subscription = await flows.created<Subscription>(
					"/subscriptions",
					{
						customer_id: customer.id,
						items: [{ price_id: price.id, quantity: 1 }],
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 30,
					},
				);
				if (onItem) await forceActive(subscription.id);
				const item = subscription.items[0];
				if (!item) throw new Error("The subscription has no item");
				return { customer, subscription, itemId: item.id };
			};

			const report = (
				itemId: string,
				quantity: number,
				extra: { key?: string; recorded_at?: number } = {},
			) =>
				app.request<UsageRecord & ErrorBody>("POST", "/usage_records", {
					subscription_item_id: itemId,
					quantity,
					idempotency_key: extra.key ?? uuidv7(),
					...(extra.recorded_at !== undefined && {
						recorded_at: extra.recorded_at,
					}),
				});

			const storedRecords = async (itemId: string) => {
				const { rows } = await app.database.pool.query<{ records: number }>(
					"select count(*)::int as records from usage_records where subscription_item_id = $1",
					[stripPrefix(itemId)],
				);
				return rows[0]?.records;
			};

			it("a usage record that reuses another subscription item's key returns 422 IDEMPOTENCY_KEY_REUSE and stores nothing", async () => {
				const clockId = await flows.makeClock(START);
				const first = await tieredSubscription(clockId);
				const second = await tieredSubscription(clockId);
				const key = uuidv7();

				const stored = await report(first.itemId, 10, { key });
				const reused = await report(second.itemId, 10, { key });

				expect(stored.status, JSON.stringify(stored.json)).toBe(201);
				expect(reused.status, JSON.stringify(reused.json)).toBe(422);
				expect(reused.json.error.code).toBe("IDEMPOTENCY_KEY_REUSE");
				expect(await storedRecords(second.itemId)).toBe(0);
			}, 120_000);

			it("on a test clock a usage record dated 5 minutes after the clock's time is accepted, 6 minutes after is refused with 400, and one in the clock's past is accepted", async () => {
				const clockId = await flows.makeClock(START);
				const { itemId } = await tieredSubscription(clockId);
				await app.advance(clockId, new Date("2030-01-10T00:00:00Z"));

				const fiveAhead = await report(itemId, 5, {
					recorded_at: unix("2030-01-10T00:05:00Z"),
				});
				const sixAhead = await report(itemId, 5, {
					recorded_at: unix("2030-01-10T00:06:00Z"),
				});
				const behind = await report(itemId, 5, {
					recorded_at: unix("2030-01-05T00:00:00Z"),
				});

				expect(fiveAhead.status, JSON.stringify(fiveAhead.json)).toBe(201);
				expect(sixAhead.status, JSON.stringify(sixAhead.json)).toBe(400);
				expect(behind.status, JSON.stringify(behind.json)).toBe(201);
			}, 240_000);

			it("a usage record with a timestamp of 0 is refused or stored as 1 January 1970, never as the current time", async () => {
				const clockId = await flows.makeClock(START);
				const { itemId } = await tieredSubscription(clockId);

				const zero = await report(itemId, 5, { recorded_at: 0 });

				if (zero.status === 201) {
					expect(zero.json.recorded_at).toBe(0);
				} else {
					expect(zero.status, JSON.stringify(zero.json)).toBeGreaterThanOrEqual(
						400,
					);
					expect(await storedRecords(itemId)).toBe(0);
				}
			}, 120_000);
		});

		describe("usage alerts", () => {
			const alertEvents = async (alertId: string) => {
				const found: ThresholdPayload[] = [];
				for (const event of await app.events(
					EventsEnum.METER_THRESHOLD_REACHED,
				)) {
					// SAFETY: the events table stores meter.threshold_reached with this payload.
					const data = event.data as ThresholdPayload;
					if (data.usage_alert.id === alertId) found.push(data);
				}
				return found;
			};

			const createAlert = async (body: UsageAlertBody) =>
				flows.created<UsageAlert>("/usage_alerts", body);

			it("two alerts on the same customer, meter and 50% threshold each send one event to their own channel", async () => {
				const clockId = await flows.makeClock(START);
				const customer = await flows.makeCustomer(clockId);
				const meter = await seeds.seedMeter();
				const body = {
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
					channels: ["email"],
				};
				const first = await createAlert(body);
				const second = await createAlert(body);

				const sent = await sendEvent({ customer, meter }, 5);

				expect(sent.status, JSON.stringify(sent.json)).toBe(201);
				expect(await alertEvents(first.id)).toHaveLength(1);
				expect(await alertEvents(second.id)).toHaveLength(1);
			}, 120_000);

			it("a customer-level alert for a customer in Nairobi counts an event at 1 Feb 01:00 Nairobi time in February", async () => {
				const clockId = await flows.makeClock(new Date("2030-02-01T00:00:00Z"));
				const customer = await flows.makeCustomer(clockId, "Africa/Nairobi");
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
					channels: ["email"],
				});

				const sent = await sendEvent({ customer, meter }, 5, {
					timestamp: "2030-01-31T22:00:00Z",
				});

				expect(sent.status, JSON.stringify(sent.json)).toBe(201);
				const [fired] = await alertEvents(alert.id);
				expect(fired?.period_start).toBe(unix("2030-01-31T21:00:00Z"));
			}, 120_000);

			it("a customer-level alert for a customer with no time zone counts an event at 31 Jan 22:00 UTC in January", async () => {
				const clockId = await flows.makeClock(new Date("2030-02-01T00:00:00Z"));
				const customer = await flows.makeCustomer(clockId);
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
					channels: ["email"],
				});

				const sent = await sendEvent({ customer, meter }, 5, {
					timestamp: "2030-01-31T22:00:00Z",
				});

				expect(sent.status, JSON.stringify(sent.json)).toBe(201);
				const [fired] = await alertEvents(alert.id);
				expect(fired?.period_start).toBe(unix("2030-01-01T00:00:00Z"));
			}, 120_000);
		});

		it("accepts a grace setting of 4,320 minutes and refuses 4,321", async () => {
			const graceApp = await createGraceApp(0);
			try {
				const accepted = createSenly<SenlyOptions>(graceApp.options(4_320));
				await expect(accepted.$context).resolves.toBeDefined();
				await expect(
					(async () => {
						const refused = createSenly<SenlyOptions>(graceApp.options(4_321));
						await refused.$context;
					})(),
				).rejects.toThrow(/finalizationGraceMinutes/);
			} finally {
				await graceApp.teardown();
			}
		}, 240_000);

		it("with a grace period of 0 the same late event is refused with 400 TIMESTAMP_IN_INVOICED_PERIOD", async () => {
			const graceApp = await createGraceApp(0);
			try {
				const graceSeeds = createMeteringKit(graceApp.database);
				const graceFlows = makeFlows(graceApp);
				const clockId = await graceFlows.makeClock(START);
				const customer = await graceFlows.makeCustomer(clockId);
				const meter = await graceSeeds.seedMeter();
				const metered = await graceSeeds.seedMeteredPrice(meter.id, 5);
				const pro = await graceFlows.proPrice();
				const subscription = await graceFlows.created<Subscription>(
					"/subscriptions",
					{
						customer_id: customer.id,
						items: [
							{ price_id: pro.id, quantity: 1 },
							{ price_id: metered.id, quantity: 1 },
						],
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 30,
					},
				);
				await graceApp.database.pool.query(
					"update subscriptions set status = 'ACTIVE' where id = $1",
					[stripPrefix(subscription.id)],
				);
				await graceApp.advance(clockId, new Date("2030-02-01T00:30:00Z"));

				const late = await graceApp.request<ErrorBody>(
					"POST",
					"/meter_events",
					eventBody({ externalId: customer.externalId }, meter, 100, {
						timestamp: "2030-01-31T23:30:00Z",
					}),
				);

				expect(late.status, JSON.stringify(late.json)).toBe(400);
				expect(late.json.error.code).toBe("TIMESTAMP_IN_INVOICED_PERIOD");
			} finally {
				await graceApp.teardown();
			}
		}, 300_000);
	},
);
