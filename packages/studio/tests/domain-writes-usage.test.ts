/**
 * The meter and usage event writes.
 *
 * The pure half pins the lane's own edges: the exact body, path and query
 * each write sends, and what each refuses before any callable or read. The
 * Docker half runs the app's real `$api` against PostgreSQL and Redis and
 * checks the rows each write leaves behind.
 */
import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import type { MeterSummary } from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import {
	readMeterDetail,
	readMeters,
	readUsageCustomer,
	readUsageEvents,
} from "../src/lanes/domain/read";
import type { DomainContext, UsageCustomer } from "../src/lanes/domain/read";
import {
	createMeter,
	createUsageEvent,
	meterUsage,
	updateMeter,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
	UsageCustomerOf,
} from "../src/lanes/domain/write";

const METER_ID = "mtr_0199a0a0-0000-7000-8000-000000000050";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000051";
const EVENT_ID = "uev_0199a0a0-0000-7000-8000-000000000052";
const NOW = new Date("2026-09-29T10:05:00.000Z");
const ADA: UsageCustomer = { name: "Ada Lovelace", externalId: "ada-ext" };

const METER_ANSWER = {
	id: METER_ID,
	object: "meter",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	metadata: {},
	created_at: 1_788_220_800,
	updated_at: null,
};
const METER_SUMMARY: MeterSummary = {
	id: METER_ID,
	name: "API calls",
	slug: "api-calls",
	eventName: "api.call",
	aggregation: "SUM",
	aggregationProperty: "quantity",
	active: true,
	createdAt: "2026-09-01T00:00:00.000Z",
};
const EVENT_ANSWER = {
	id: EVENT_ID,
	object: "meter_event",
	external_customer_id: "ada-ext",
	customer_id: CUSTOMER_ID,
	event_name: "api.call",
	properties: { quantity: 3 },
	idempotency_key: "studio-9c1d",
	timestamp: 1_790_676_000,
	created_at: 1_790_676_001,
};
const RECORD = {
	customerId: CUSTOMER_ID,
	eventName: "api.call",
	properties: { quantity: 3 },
	timestamp: "2026-09-29T10:00:00.000Z",
	idempotencyKey: "studio-9c1d",
};

const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await pending;
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the write to reject, but it resolved");
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Step =
	| "meters.create"
	| "meters.update"
	| "meters.usage"
	| "meterEvents.create"
	| "customer";

/**
 * A callable tree whose meter callables record each call in order and answer
 * from `answers`, and a customer reader that records its reads in the same
 * log. A step with no answer fails the case.
 */
const meterApi = (
	answers: Partial<Record<Exclude<Step, "customer">, DomainWriteCallable>>,
	customer: UsageCustomer | null = ADA,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "customer">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: { create: refuse, update: refuse, delete: refuse },
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: {
			create: record("meters.create"),
			update: record("meters.update"),
			usage: record("meters.usage"),
		},
		meterEvents: { create: record("meterEvents.create") },
	};
	const customerOf: UsageCustomerOf = async (customerId) => {
		calls.push({ op: "customer", context: { params: { id: customerId } } });
		return customer;
	};
	return {
		api,
		customerOf,
		calls,
		ops: () => calls.map((call) => call.op),
		sent: () => calls.find((call) => call.op !== "customer")?.context,
	};
};

describe("meter and usage event writes", () => {
	it("creates a meter with the sdk's field names, and no property for COUNT", async () => {
		const sum = meterApi({ "meters.create": async () => METER_ANSWER });
		expect(
			await createMeter(sum.api, {
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "SUM",
				aggregationProperty: "quantity",
			}),
		).toEqual(METER_SUMMARY);
		expect(sum.sent()).toEqual({
			body: {
				name: "API calls",
				slug: "api-calls",
				event_name: "api.call",
				aggregation: "SUM",
				aggregation_property: "quantity",
			},
		});

		const count = meterApi({
			"meters.create": async () => ({
				...METER_ANSWER,
				aggregation: "COUNT",
				aggregation_property: null,
			}),
		});
		await createMeter(count.api, {
			name: "Logins",
			slug: "logins",
			eventName: "auth.login",
			aggregation: "COUNT",
		});
		expect(count.sent()).toEqual({
			body: {
				name: "Logins",
				slug: "logins",
				event_name: "auth.login",
				aggregation: "COUNT",
			},
		});
	});

	it("updates by the path id and sends only the fields given", async () => {
		for (const patch of [
			{ name: "API requests" },
			{ active: false },
			{ name: "API requests", active: true },
		]) {
			const { api, sent } = meterApi({
				"meters.update": async () => METER_ANSWER,
			});
			await updateMeter(api, METER_ID, patch);
			expect(sent(), JSON.stringify(patch)).toEqual({
				params: { id: METER_ID },
				body: patch,
			});
		}
	});

	it("asks for usage with Date bounds and answers the figures with ISO bounds", async () => {
		const { api, sent } = meterApi({
			"meters.usage": async () => ({
				object: "meter_usage",
				meter_id: METER_ID,
				customer_id: CUSTOMER_ID,
				period_start: 1_788_220_800,
				period_end: 1_790_812_800,
				measured_usage: 12,
				available_credits: 5,
				billable_usage: 7,
			}),
		});
		expect(
			await meterUsage(api, METER_ID, {
				customer: CUSTOMER_ID,
				start: "2026-09-01T00:00:00.000Z",
				end: "2026-10-01T00:00:00.000Z",
			}),
		).toEqual({
			meterId: METER_ID,
			customerId: CUSTOMER_ID,
			periodStart: "2026-09-01T00:00:00.000Z",
			periodEnd: "2026-10-01T00:00:00.000Z",
			measured: 12,
			credited: 5,
			billable: 7,
		});
		// An in-process call skips the query schema's coercion: a string here
		// reaches the SDK's `toISOString` and throws.
		expect(sent()?.query?.period_start).toBeInstanceOf(Date);
		expect(sent()).toEqual({
			params: { id: METER_ID },
			query: {
				customer_id: CUSTOMER_ID,
				period_start: new Date("2026-09-01T00:00:00.000Z"),
				period_end: new Date("2026-10-01T00:00:00.000Z"),
			},
		});
	});

	it("answers a usage read that fails or answers garbage as unavailable, since it wrote nothing", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const query = {
			customer: CUSTOMER_ID,
			start: "2026-09-01T00:00:00.000Z",
			end: "2026-10-01T00:00:00.000Z",
		};
		const broken = meterApi({
			"meters.usage": async () => {
				throw new Error("connection reset");
			},
		});
		expect(
			(await rejection(meterUsage(broken.api, METER_ID, query))).code,
		).toBe("domain_unavailable");
		const garbled = meterApi({ "meters.usage": async () => ({ nope: 1 }) });
		expect(
			(await rejection(meterUsage(garbled.api, METER_ID, query))).code,
		).toBe("domain_unavailable");
		vi.restoreAllMocks();
	});

	it("records an event under the customer's external id with the form's key", async () => {
		const { api, customerOf, sent, ops } = meterApi({
			"meterEvents.create": async () => EVENT_ANSWER,
		});
		expect(await createUsageEvent(api, RECORD, customerOf, NOW)).toEqual({
			id: EVENT_ID,
			customerId: CUSTOMER_ID,
			customerName: "Ada Lovelace",
			externalCustomerId: "ada-ext",
			eventName: "api.call",
			properties: { quantity: 3 },
			timestamp: "2026-09-29T10:00:00.000Z",
			createdAt: "2026-09-29T10:00:01.000Z",
		});
		expect(ops()).toEqual(["customer", "meterEvents.create"]);
		expect(sent()).toEqual({
			body: {
				external_customer_id: "ada-ext",
				event_name: "api.call",
				properties: { quantity: 3 },
				idempotency_key: "studio-9c1d",
				timestamp: new Date("2026-09-29T10:00:00.000Z"),
			},
		});
	});

	it("stamps an event without a timestamp with the lane's clock, as a Date", async () => {
		const { api, customerOf, sent } = meterApi({
			"meterEvents.create": async () => EVENT_ANSWER,
		});
		const { timestamp: _timestamp, ...untimed } = RECORD;
		await createUsageEvent(api, untimed, customerOf, NOW);
		expect(sent()?.body).toMatchObject({ timestamp: NOW });
	});

	it("refuses a customer without an external id, or no customer, before the sdk", async () => {
		const bare = meterApi({}, { name: "Grace Hopper", externalId: null });
		expect(
			(
				await rejection(
					createUsageEvent(bare.api, RECORD, bare.customerOf, NOW),
				)
			).code,
		).toBe("customer_has_no_external_id");
		expect(bare.ops()).toEqual(["customer"]);

		const gone = meterApi({}, null);
		expect(
			(
				await rejection(
					createUsageEvent(gone.api, RECORD, gone.customerOf, NOW),
				)
			).code,
		).toBe("invalid_input");
		expect(gone.ops()).toEqual(["customer"]);
	});

	it("refuses a bad body and a malformed id before any callable or read", async () => {
		const { api, customerOf, calls } = meterApi({});
		// Thunks, so each call starts only when its case is awaited and no
		// rejection sits unhandled while an earlier case runs.
		const refused: Array<[string, () => Promise<unknown>, string]> = [
			[
				"COUNT with a property",
				() =>
					createMeter(api, {
						name: "Logins",
						slug: "logins",
						eventName: "auth.login",
						aggregation: "COUNT",
						aggregationProperty: "n",
					}),
				"invalid_input",
			],
			["empty patch", () => updateMeter(api, METER_ID, {}), "invalid_input"],
			[
				"billing term in the patch",
				() => updateMeter(api, METER_ID, { eventName: "api.request" }),
				"invalid_input",
			],
			[
				"malformed id on update",
				() => updateMeter(api, "mtr_nope", { name: "x" }),
				"unknown_meter",
			],
			[
				"malformed id on usage",
				() =>
					meterUsage(api, "mtr_nope", {
						customer: CUSTOMER_ID,
						start: "2026-09-01T00:00:00.000Z",
						end: "2026-10-01T00:00:00.000Z",
					}),
				"unknown_meter",
			],
			[
				"blank key",
				() =>
					createUsageEvent(
						api,
						{ ...RECORD, idempotencyKey: " " },
						customerOf,
						NOW,
					),
				"invalid_input",
			],
		];
		for (const [label, run, code] of refused) {
			expect((await rejection(run())).code, label).toBe(code);
		}
		expect(calls).toEqual([]);
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"meter and usage event writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		/**
		 * The app's own instance, booted as a user's would be: the statuses
		 * and refusals asserted below are the SDK's, not the lane's.
		 */
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let customerOf: UsageCustomerOf;
		let ada = "";
		let grace = "";
		let meterId = "";
		let eventId = "";

		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

		const count = async (sql: string, value: string) =>
			(await kit.pool.query<{ count: number }>(sql, [value])).rows[0]?.count;

		const SUM_METER = {
			name: "API calls",
			slug: "api-calls",
			eventName: "api.call",
			aggregation: "SUM",
			aggregationProperty: "quantity",
		};
		const RECORD = (idempotencyKey: string, customerId = ada) => ({
			customerId,
			eventName: "api.call",
			properties: { quantity: 5 },
			timestamp: "2026-09-29T10:00:00.000Z",
			idempotencyKey,
		});
		const EVENT_COUNT =
			"select count(*)::int as count from usage_events where idempotency_key = $1";

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches the members it needs
			// structurally, as the lane and the connector do.
			senly = createSenly({
				appName: "studio-usage-writes-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-usage-writes-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			ctx = await senly.$context;
			customerOf = (id) => readUsageCustomer(ctx, id);
			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
					external_id: "ada-ext",
				})
			).id;
			grace = (
				await kit.internalAdapter.createCustomer({
					email: "grace@example.com",
					first_name: "Grace",
					last_name: "Hopper",
				})
			).id;
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a meter once per slug", async () => {
			const created = await createMeter(senly.$api, SUM_METER);
			// The in-process call skips body parsing, so the adapter writes
			// `active: undefined` and the column's default(true) fills it.
			expect(created).toMatchObject({
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "SUM",
				aggregationProperty: "quantity",
				active: true,
			});
			meterId = created.id;

			const stored = await kit.pool.query<{ active: boolean }>(
				"select active from meters where id = $1",
				[rowId(meterId)],
			);
			expect(stored.rows[0]?.active).toBe(true);

			const duplicate = await rejection(createMeter(senly.$api, SUM_METER));
			expect(duplicate.code).toBe("invalid_input");
			expect(duplicate.message).toContain("slug");
			expect(
				await count(
					"select count(*)::int as count from meters where slug = $1",
					"api-calls",
				),
			).toBe(1);
		});

		it("records one event per key under Ada's external id", async () => {
			const recorded = await createUsageEvent(
				senly.$api,
				RECORD("k1"),
				customerOf,
				new Date(),
			);
			expect(recorded).toMatchObject({
				customerId: ada,
				customerName: "Ada Lovelace",
				externalCustomerId: "ada-ext",
				eventName: "api.call",
				properties: { quantity: 5 },
				timestamp: "2026-09-29T10:00:00.000Z",
			});
			eventId = recorded.id;

			const replay = await createUsageEvent(
				senly.$api,
				RECORD("k1"),
				customerOf,
				new Date(),
			);
			expect(replay.id).toBe(eventId);
			expect(await count(EVENT_COUNT, "k1")).toBe(1);

			const row = (
				await kit.pool.query<{ customer_id: string; timestamp: Date }>(
					`select customer_id, "timestamp" from usage_events where idempotency_key = 'k1'`,
				)
			).rows[0];
			expect(row?.customer_id).toBe(rowId(ada));
			expect(row?.timestamp.toISOString()).toBe("2026-09-29T10:00:00.000Z");
		});

		it("measures Ada's usage for September", async () => {
			expect(
				await meterUsage(senly.$api, meterId, {
					customer: ada,
					start: "2026-09-01T00:00:00.000Z",
					end: "2026-10-01T00:00:00.000Z",
				}),
			).toEqual({
				meterId,
				customerId: ada,
				periodStart: "2026-09-01T00:00:00.000Z",
				periodEnd: "2026-10-01T00:00:00.000Z",
				measured: 5,
				credited: 0,
				billable: 5,
			});
			expect(
				await meterUsage(senly.$api, meterId, {
					customer: ada,
					start: "2026-08-01T00:00:00.000Z",
					end: "2026-09-01T00:00:00.000Z",
				}),
			).toMatchObject({ measured: 0 });
		});

		it("reads the meter with its events and lists them by customer", async () => {
			const detail = await readMeterDetail(ctx, meterId);
			expect(detail.recentEvents.map((event) => event.id)).toEqual([eventId]);
			expect(detail.prices).toEqual([]);
			expect(detail.filter).toBeNull();

			const listed = await readUsageEvents(ctx, { limit: 25, customer: ada });
			expect(listed.data).toHaveLength(1);
			expect(listed.data[0]?.customerName).toBe("Ada Lovelace");
		});

		it("refuses Grace, who has no external id, without a row", async () => {
			expect(
				(
					await rejection(
						createUsageEvent(
							senly.$api,
							RECORD("k2", grace),
							customerOf,
							new Date(),
						),
					)
				).code,
			).toBe("customer_has_no_external_id");
			expect(await count(EVENT_COUNT, "k2")).toBe(0);
		});

		it("renames without touching the terms, retires, and then refuses events", async () => {
			expect(
				await updateMeter(senly.$api, meterId, { name: "API requests" }),
			).toMatchObject({
				name: "API requests",
				eventName: "api.call",
				aggregation: "SUM",
			});

			expect(
				await updateMeter(senly.$api, meterId, { active: false }),
			).toMatchObject({ active: false });
			const stored = await kit.pool.query<{ active: boolean }>(
				"select active from meters where id = $1",
				[rowId(meterId)],
			);
			expect(stored.rows[0]?.active).toBe(false);
			const retired = await readMeters(ctx, { limit: 25, active: false });
			expect(retired.data.map((meter) => meter.id)).toContain(meterId);

			// The SDK's NO_ACTIVE_METER is a 400: the payload names no live meter.
			expect(
				(
					await rejection(
						createUsageEvent(senly.$api, RECORD("k3"), customerOf, new Date()),
					)
				).code,
			).toBe("invalid_input");
			expect(await count(EVENT_COUNT, "k3")).toBe(0);

			expect(
				(
					await rejection(
						updateMeter(
							senly.$api,
							"mtr_00000000-0000-4000-8000-000000000000",
							{ name: "x" },
						),
					)
				).code,
			).toBe("unknown_meter");
		});
	},
);
