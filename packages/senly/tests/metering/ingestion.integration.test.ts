import {
	CounterStrategy,
	Ingestion,
	type IngestionError,
	type MeterEventSink,
	memoryStore,
	initializeRedisStore,
	redisStore,
} from "@senly/ingestion";
import { UsageAggregation } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestRedis } from "@/test-support/redis-harness";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, DAY_MS, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

describe.skipIf(unavailable !== null)(
	"@senly/ingestion counter readings into a real Senly (PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("a Redis value changed under the same revision stops billing and stays untouched", async () => {
			const fixture = await createTestRedis();
			const redis = new Redis({ host: fixture.host, port: fixture.port });
			try {
				const meter = await seeds.seedMeter(UsageAggregation.SUM, "wh");
				const customer = await seeds.seedCustomer();
				const now = Date.now();
				const storeId = await initializeRedisStore(redis);
				const open = () => {
					const ingestion = Ingestion({
						billing: app.senly,
						store: redisStore(redis, { storeId }),
						flushInterval: 60_000,
						onError: () => {},
					});
					const client = ingestion
						.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
						.ingest(meter.event_name)
						.client({ externalCustomerId: customer.external_id! });
					return { ingestion, client };
				};
				const first = open();
				await first.client.record(10, { at: now - 3000 });
				const key = (await redis.keys("senly:ingestion:*")).find((k) =>
					k.endsWith("]"),
				);
				if (!key) throw new Error("Missing Redis checkpoint");
				const baseline = await redis.hget(key, "value");
				if (!baseline) throw new Error("Missing baseline");
				await first.client.record(12, { at: now - 2000 });
				expect(await redis.hget(key, "value")).not.toBe(baseline);
				const rejectChange = async (
					writer: ReturnType<typeof open>,
					value: string,
				) => {
					await redis.hset(key, "value", value);
					const before = await redis.hgetall(key);
					const result = await writer.client.record(18, { at: now - 1000 });
					await writer.ingestion.close();
					expect(result).toEqual({
						status: "rejected",
						reason: "INVALID_CHECKPOINT",
					});
					expect(writer.ingestion.stats().pendingEvents).toBe(0);
					expect(await redis.hgetall(key)).toEqual(before);
				};
				await rejectChange(first, baseline);
				const restarted = open();
				await restarted.ingestion.flush();
				await rejectChange(restarted, "broken JSON");
				const events = await app.senly.meterEvents.list({
					external_customer_id: customer.external_id!,
					event_name: meter.event_name,
					limit: 100,
				});
				expect(events.data).toEqual([]);
			} finally {
				redis.disconnect();
				await fixture.teardown();
			}
		}, 60_000);

		test("only verified Redis history resumes a missing checkpoint and an empty catalog refuses replay", async () => {
			const fixture = await createTestRedis();
			const redis = new Redis({ host: fixture.host, port: fixture.port });
			try {
				const storeId = await initializeRedisStore(redis);
				await expect(initializeRedisStore(redis)).rejects.toThrow();
				const meter = await seeds.seedMeter(UsageAggregation.SUM, "wh");
				const customer = await seeds.seedCustomer();
				const at = Date.now() - 5000;
				const run = async (values: number[]) => {
					const ingestion = Ingestion({
						billing: app.senly,
						store: redisStore(redis, { storeId, durable: true }),
						onError: () => {},
					});
					const client = ingestion
						.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
						.ingest(meter.event_name)
						.client({ externalCustomerId: customer.external_id! });
					const results = [];
					for (const [i, v] of values.entries())
						results.push(await client.record(v, { at: at + i * 1000 }));
					await ingestion.close();
					return results;
				};
				await run([100, 110]);
				const key = (await redis.keys("senly:ingestion:*")).find((k) =>
					k.endsWith("]"),
				);
				if (!key) throw new Error("Missing Redis checkpoint");
				await redis.del(key);
				const replay = await run([100, 110, 115]);
				expect(replay[0]).toEqual({
					status: "rejected",
					reason: "OUT_OF_ORDER",
				});
				expect(replay[2]).toEqual({ status: "persisted" });
				const altered = (await redis.hget(key, "value"))?.replace("115", "50");
				if (!altered) throw new Error("Missing restored checkpoint");
				await redis.hset(key, "value", altered);
				const rejected = { status: "rejected", reason: "INVALID_CHECKPOINT" };
				expect(await run([120])).toEqual([rejected]);
				await redis.del(key);
				await redis.hdel("senly:ingestion:catalog", "copy:" + key);
				expect(await run([100, 110])).toEqual([rejected, rejected]);
				await redis.hdel("senly:ingestion:catalog", key, "prior:" + key);
				expect(await run([100, 110])).toEqual([rejected, rejected]);
				await redis.del("senly:ingestion:catalog");
				await expect(initializeRedisStore(redis)).rejects.toThrow();
				await redis.del("senly:ingestion:registered");
				expect(await run([100, 110])).toEqual([rejected, rejected]);
				await initializeRedisStore(redis);
				expect(await run([100, 110])).toEqual([rejected, rejected]);
				const events = await app.senly.meterEvents.list({
					external_customer_id: customer.external_id!,
					event_name: meter.event_name,
					limit: 100,
				});
				expect(events.data.map((e) => e.properties.wh).sort()).toEqual([10, 5]);
			} finally {
				redis.disconnect();
				await fixture.teardown();
			}
		}, 60_000);

		test("an expired Redis owner cannot commit, renew, or release the new owner's lease", async () => {
			const fixture = await createTestRedis();
			const redis = new Redis({ host: fixture.host, port: fixture.port });
			try {
				const storeId = await initializeRedisStore(redis);
				const store = redisStore(redis, {
					storeId,
					leaseMs: 5000,
					durable: true,
				});
				const meter = await seeds.seedMeter(UsageAggregation.SUM, "wh");
				const customer = await seeds.seedCustomer();
				const at = Date.now() - 5000;
				const former = await store.acquire("lease-check");
				if (!former) throw new Error("Missing test lease");
				await redis.pexpire("lease-check:lease", 0);
				const successor = await store.acquire("lease-check");
				if (!successor) throw new Error("Missing test successor");
				expect(await former.renew()).toBe(false);
				await former.release();
				expect(await successor.renew()).toBe(true);
				await successor.release();
				const open = (billing: MeterEventSink = app.senly) => {
					const ingestion = Ingestion({
						billing,
						store,
						onError: () => {},
						flushInterval: 60_000,
					});
					const client = ingestion
						.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
						.ingest(meter.event_name)
						.client({ externalCustomerId: customer.external_id! });
					return { ingestion, client };
				};
				const seen = Promise.withResolvers<void>();
				const reply = Promise.withResolvers<void>();
				const old = open({
					meterEvents: {
						async batch(input) {
							const response = await app.senly.meterEvents.batch(input);
							seen.resolve();
							await reply.promise;
							return response;
						},
					},
				});
				await old.client.record(100, { at });
				await old.client.record(110, { at: at + 1000 });
				const flushing = old.ingestion.flush();
				await seen.promise;
				const next = open();
				const busy = { status: "retry", reason: "SERIES_BUSY" };
				expect(await next.client.record(115, { at: at + 2000 })).toEqual(busy);
				const [lease] = await redis.keys("senly:ingestion:*:lease");
				if (!lease) throw new Error("Missing Redis lease");
				await redis.pexpire(lease, 0);
				await next.ingestion.flush();
				expect(await next.client.record(115, { at: at + 2000 })).toEqual({
					status: "persisted",
				});
				reply.resolve();
				await flushing;
				expect(await old.client.record(120, { at: at + 3000 })).toEqual({
					status: "conflict",
				});
				await old.ingestion.close();
				const third = open();
				expect(await third.client.record(120, { at: at + 3000 })).toEqual(busy);
				await next.ingestion.close();
				expect(await third.client.record(120, { at: at + 3000 })).toEqual({
					status: "persisted",
				});
				await third.ingestion.close();
				const events = await app.senly.meterEvents.list({
					external_customer_id: customer.external_id!,
					event_name: meter.event_name,
					limit: 100,
				});
				expect(events.data.map((e) => e.properties.wh).sort()).toEqual([
					10, 5, 5,
				]);
			} finally {
				redis.disconnect();
				await fixture.teardown();
			}
		}, 60_000);

		test("records register growth as meter events, refuses stale readings, and replays unsent usage once", async () => {
			const meter = await seeds.seedMeter(UsageAggregation.SUM, "wh");
			const customer = await seeds.seedCustomer();
			const store = memoryStore();
			const errors: IngestionError[] = [];
			const now = Date.now();
			const unavailable = {
				meterEvents: {
					batch: async () => {
						throw Object.assign(new Error("Senly is restarting"), {
							statusCode: 503,
						});
					},
				},
			};
			const run = async (
				billing: MeterEventSink,
				readings: Array<[number, number]>,
			) => {
				const ingestion = Ingestion({
					billing,
					store,
					onError: (error) => errors.push(error),
				});
				const meterClient = ingestion
					.strategy(
						new CounterStrategy({ property: "wh", scale: 1000, interval: 0 }),
					)
					.ingest(meter.event_name)
					.client({
						externalCustomerId: customer.external_id!,
						device: "inverter-7",
					});
				for (const [kwh, at] of readings) await meterClient.record(kwh, { at });
				await ingestion.close();
			};

			await run(app.senly, [
				[100, now - 40 * DAY_MS],
				[101.5, now - 39 * DAY_MS],
			]);
			await run(unavailable, [
				[101.5, now - 39 * DAY_MS],
				[102.25, now - 3 * 60_000],
			]);
			await run(app.senly, [
				[102.25, now - 3 * 60_000],
				[103, now - 60_000],
			]);

			const list = await app.senly.meterEvents.list({
				external_customer_id: customer.external_id!,
				event_name: meter.event_name,
				limit: 100,
			});
			expect(list.data.map((event) => event.properties.wh).sort()).toEqual([
				750, 750,
			]);
			expect(errors.map((error) => error.code)).toEqual([
				"EVENT_REJECTED",
				"SEND_FAILED",
			]);
			expect(errors[0]?.events[0]?.properties.wh).toBe(1500);
			expect(list.data.map((event) => event.idempotency_key)).toContain(
				errors[1]?.events[0]?.idempotency_key,
			);
		}, 60_000);
	},
);
