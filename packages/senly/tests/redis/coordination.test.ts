import type { LogFieldInput } from "@senly/logger";
import { describe, expect, test } from "vitest";

import {
	acquireDuplicateWorkGuard,
	releaseDuplicateWorkGuard,
	withDuplicateWorkGuard,
} from "@/core/redis/coordination";
import type { RedisClient } from "@/core/types/redis";

class FakeRedis implements RedisClient<FakeRedis> {
	values = new Map<string, unknown>();
	fail = false;
	releaseFail = false;

	prefixKey(key: string) {
		return `test:${key}`;
	}

	async get<T>(key: string): Promise<T | null> {
		// SAFETY: callers specify the same type they stored under this key in FakeRedis.
		const value = this.values.get(key) as T | undefined;
		return value ?? null;
	}

	async set<T>(key: string, value: T): Promise<void> {
		this.values.set(key, value);
	}

	setIfAbsent?: <T>(key: string, value: T) => Promise<boolean> = async (
		key,
		value,
	) => {
		if (this.fail) throw new Error("redis down");
		if (this.values.has(key)) return false;
		this.values.set(key, value);
		return true;
	};

	async del(key: string): Promise<void> {
		this.values.delete(key);
	}

	delIfValue?: <T>(key: string, value: T) => Promise<boolean> = async (
		key,
		value,
	) => {
		if (this.releaseFail) throw new Error("release failed");
		if (this.values.get(key) !== value) return false;
		this.values.delete(key);
		return true;
	};

	async consume(_key: string, _maxRequests: number, _windowSeconds: number) {
		return { admitted: true, count: 1, remaining: 0, reset: 1 };
	}

	async consumeAll(buckets: readonly unknown[]) {
		return buckets.map(() => ({
			admitted: true,
			count: 1,
			remaining: 0,
			reset: 1,
		}));
	}

	getRawClient(): FakeRedis {
		return this;
	}
}

const createLogCollector = () => {
	const events: Array<{
		level: string;
		message: string;
		fields?: LogFieldInput;
	}> = [];
	return {
		events,
		logger: {
			set() {},
			flush: async () => {},
			logWarning(message: string, fields?: LogFieldInput) {
				events.push({ level: "warn", message, fields });
			},
			info(message: string, fields?: LogFieldInput) {
				events.push({ level: "info", message, fields });
			},
			warn(message: string, fields?: LogFieldInput) {
				events.push({ level: "warn", message, fields });
			},
			error(error: Error | string, fields?: LogFieldInput) {
				events.push({
					level: "error",
					message: error instanceof Error ? error.message : error,
					fields,
				});
			},
		},
	};
};

describe("Redis duplicate-work coordination", () => {
	test("acquires and releases a short-lived guard", async () => {
		const redis = new FakeRedis();
		const guard = await acquireDuplicateWorkGuard({
			redis,
			key: "coord:callback:event_1",
			ttlMs: 1_000,
		});

		expect(guard.state).toBe("acquired");
		expect(redis.values.has("coord:callback:event_1")).toBe(true);

		await releaseDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_1",
				ttlMs: 1_000,
			},
			guard,
		);

		expect(redis.values.has("coord:callback:event_1")).toBe(false);
	});

	test("skips contended work unless the caller asks to run anyway", async () => {
		const redis = new FakeRedis();
		const logs = createLogCollector();
		await redis.set("coord:status:pi_1", "existing");
		let ran = false;

		const skipped = await withDuplicateWorkGuard(
			{
				redis,
				key: "coord:status:pi_1",
				ttlMs: 1_000,
				logger: logs.logger,
				skipReason: "status_check_already_in_progress",
			},
			async () => {
				ran = true;
				return "ran";
			},
		);

		expect(skipped).toBeUndefined();
		expect(ran).toBe(false);
		expect(logs.events).toContainEqual(
			expect.objectContaining({
				level: "warn",
				message: "Duplicate work skipped",
				fields: expect.objectContaining({
					outcome: "duplicate_work_skipped",
					coordination: expect.objectContaining({
						mechanism: "redis",
						leaseKey: "coord:status:pi_1",
						reason: "status_check_already_in_progress",
					}),
				}),
			}),
		);

		const result = await withDuplicateWorkGuard(
			{
				redis,
				key: "coord:status:pi_1",
				ttlMs: 1_000,
				runWhenContended: true,
			},
			async () => "durable-db-path",
		);

		expect(result).toBe("durable-db-path");
	});

	test("fails open when Redis is unavailable", async () => {
		const redis = new FakeRedis();
		redis.fail = true;
		const logs = createLogCollector();
		let ran = false;

		const result = await withDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_2",
				ttlMs: 1_000,
				logger: logs.logger,
			},
			async (guard) => {
				ran = true;
				expect(guard.state).toBe("degraded");
				return "db-correctness";
			},
		);

		expect(ran).toBe(true);
		expect(result).toBe("db-correctness");
		expect(logs.events).toContainEqual(
			expect.objectContaining({
				level: "warn",
				message: "Redis coordination unavailable",
				fields: expect.objectContaining({
					outcome: "degraded",
					coordination: expect.objectContaining({
						degraded: true,
						mechanism: "redis",
						reason: "redis_unavailable",
					}),
				}),
			}),
		);
	});

	test("does not release a newer holder after expiry/reacquire", async () => {
		const redis = new FakeRedis();
		const first = await acquireDuplicateWorkGuard({
			redis,
			key: "coord:callback:event_3",
			ttlMs: 1_000,
		});

		await redis.set("coord:callback:event_3", "new-holder");

		await releaseDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_3",
				ttlMs: 1_000,
			},
			first,
		);

		expect(await redis.get<string>("coord:callback:event_3")).toBe(
			"new-holder",
		);
	});

	test("stale duplicate callback workers still run the durable DB path", async () => {
		const redis = new FakeRedis();
		await redis.set("coord:callback:event_4", "active-holder");
		const results = await Promise.all(
			Array.from({ length: 3 }, () =>
				withDuplicateWorkGuard(
					{
						redis,
						key: "coord:callback:event_4",
						ttlMs: 1_000,
						runWhenContended: true,
					},
					async () => "provider-replay-db-path",
				),
			),
		);

		expect(results).toEqual([
			"provider-replay-db-path",
			"provider-replay-db-path",
			"provider-replay-db-path",
		]);
	});

	test("a guard is acquired, contended or degraded, and only an acquired guard releases its key", async () => {
		const redis = new FakeRedis();
		const options = { redis, key: "coord:callback:event_9", ttlMs: 1_000 };
		const held = await acquireDuplicateWorkGuard(options);
		const contended = await acquireDuplicateWorkGuard(options);
		const withoutAtomicSet = await acquireDuplicateWorkGuard({
			...options,
			redis: Object.assign(new FakeRedis(), { setIfAbsent: undefined }),
		});
		redis.fail = true;
		const unavailable = await acquireDuplicateWorkGuard(options);

		expect(
			[held, contended, withoutAtomicSet, unavailable].map(
				(guard) => guard.state,
			),
		).toEqual(["acquired", "contended", "degraded", "degraded"]);

		await releaseDuplicateWorkGuard(options, contended);
		expect(await redis.get<string>(options.key)).toBe(held.token);
		await releaseDuplicateWorkGuard(options, held);
		expect(redis.values.has(options.key)).toBe(false);
	});

	test("Redis restart or eviction before release is tolerated", async () => {
		const redis = new FakeRedis();
		const guard = await acquireDuplicateWorkGuard({
			redis,
			key: "coord:callback:event_5",
			ttlMs: 1_000,
		});

		redis.values.clear();

		await releaseDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_5",
				ttlMs: 1_000,
			},
			guard,
		);

		expect(redis.values.has("coord:callback:event_5")).toBe(false);
	});

	test("release failures are logged as degraded coordination", async () => {
		const redis = new FakeRedis();
		const logs = createLogCollector();
		const guard = await acquireDuplicateWorkGuard({
			redis,
			key: "coord:callback:event_6",
			ttlMs: 1_000,
		});

		redis.releaseFail = true;

		await releaseDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_6",
				ttlMs: 1_000,
				logger: logs.logger,
			},
			guard,
		);

		expect(logs.events).toContainEqual(
			expect.objectContaining({
				level: "warn",
				message: "Redis coordination release failed",
				fields: expect.objectContaining({
					outcome: "degraded",
					coordination: expect.objectContaining({
						degraded: true,
						mechanism: "redis",
						reason: "release_failed",
					}),
				}),
			}),
		);
	});

	test("missing atomic acquire support fails open to the DB path", async () => {
		const redis = new FakeRedis();
		const logs = createLogCollector();
		redis.setIfAbsent = undefined;
		let ran = false;

		const result = await withDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_7",
				ttlMs: 1_000,
				logger: logs.logger,
			},
			async (guard) => {
				ran = true;
				expect(guard.state).toBe("degraded");
				return "db-path";
			},
		);

		expect(ran).toBe(true);
		expect(result).toBe("db-path");
		expect(logs.events).toContainEqual(
			expect.objectContaining({
				level: "warn",
				message: "Redis coordination unavailable",
				fields: expect.objectContaining({
					outcome: "degraded",
					coordination: expect.objectContaining({
						reason: "missing_atomic_set_if_absent",
					}),
				}),
			}),
		);
	});

	test("missing atomic release support leaves the TTL lease in place", async () => {
		const redis = new FakeRedis();
		const logs = createLogCollector();
		redis.delIfValue = undefined;

		const guard = await acquireDuplicateWorkGuard({
			redis,
			key: "coord:callback:event_8",
			ttlMs: 1_000,
		});

		await releaseDuplicateWorkGuard(
			{
				redis,
				key: "coord:callback:event_8",
				ttlMs: 1_000,
				logger: logs.logger,
			},
			guard,
		);

		expect(await redis.get<string>("coord:callback:event_8")).toBe(guard.token);
		expect(logs.events).toContainEqual(
			expect.objectContaining({
				level: "warn",
				message: "Redis coordination release skipped",
				fields: expect.objectContaining({
					outcome: "degraded",
					coordination: expect.objectContaining({
						reason: "missing_atomic_token_release",
					}),
				}),
			}),
		);
	});
});
