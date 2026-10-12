import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = redisUnavailableReason();

describe.skipIf(skip !== null)(
	"rate-limit atomic bounded admission (real Redis)",
	() => {
		let redis: TestRedis;
		let raw: Redis;
		let adapter: ReturnType<typeof ioRedisAdapter>;

		const uniqueKey = (label: string) =>
			`test:${label}:${Math.random().toString(36).slice(2, 10)}`;

		beforeAll(async () => {
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			adapter = ioRedisAdapter({ client: raw as never, keyPrefix: "rl-test:" });
		}, 60_000);

		afterAll(async () => {
			raw?.disconnect();
			await redis?.teardown();
		});

		it("admits below and at the limit, then rejects the first over-limit request", async () => {
			const key = uniqueKey("limit");
			const results = [];
			for (let i = 0; i < 6; i += 1) {
				results.push(await adapter.consume(key, 5, 60));
			}

			expect(results.slice(0, 5).map((r) => r.admitted)).toEqual([
				true,
				true,
				true,
				true,
				true,
			]);
			expect(results[5]!.admitted).toBe(false);
			expect(results[5]!.count).toBe(5);
			expect(results[5]!.remaining).toBe(0);
		});

		it("keeps cardinality bounded under thousands of rejected requests", async () => {
			const key = uniqueKey("bounded");
			for (let i = 0; i < 5; i += 1) {
				await adapter.consume(key, 5, 60);
			}

			for (let i = 0; i < 2000; i += 1) {
				const result = await adapter.consume(key, 5, 60);
				expect(result.admitted).toBe(false);
			}

			const cardinality = await raw.zcard(adapter.prefixKey(key));
			expect(cardinality).toBe(5);
		});

		it("removes expired members so a slot frees after the window", async () => {
			const key = uniqueKey("expiry");
			const first = await adapter.consume(key, 1, 1);
			expect(first.admitted).toBe(true);

			const second = await adapter.consume(key, 1, 1);
			expect(second.admitted).toBe(false);

			await new Promise((resolve) => setTimeout(resolve, 1100));

			const third = await adapter.consume(key, 1, 1);
			expect(third.admitted).toBe(true);
			expect(third.count).toBe(1);
		});

		it("never admits more than the limit under concurrency", async () => {
			const key = uniqueKey("concurrent");
			const attempts = 50;
			const results = await Promise.all(
				Array.from({ length: attempts }, () => adapter.consume(key, 5, 60)),
			);

			const admitted = results.filter((r) => r.admitted).length;
			expect(admitted).toBe(5);

			const cardinality = await raw.zcard(adapter.prefixKey(key));
			expect(cardinality).toBe(5);
		});

		it("keeps independent keys independent", async () => {
			const keyA = uniqueKey("a");
			const keyB = uniqueKey("b");

			for (let i = 0; i < 3; i += 1) await adapter.consume(keyA, 3, 60);
			expect((await adapter.consume(keyA, 3, 60)).admitted).toBe(false);

			expect((await adapter.consume(keyB, 3, 60)).admitted).toBe(true);
		});

		it("sets a key TTL and reports an exact-ish next-admission timestamp", async () => {
			const key = uniqueKey("ttl");
			const before = Date.now();
			for (let i = 0; i < 3; i += 1) await adapter.consume(key, 3, 60);
			const rejected = await adapter.consume(key, 3, 60);
			const after = Date.now();

			expect(rejected.admitted).toBe(false);
			// reset = oldest member + window, so it sits in (before, before + window].
			expect(rejected.reset).toBeGreaterThan(before);
			expect(rejected.reset).toBeLessThanOrEqual(after + 60_000);

			const ttl = await raw.ttl(adapter.prefixKey(key));
			expect(ttl).toBeGreaterThan(0);
			expect(ttl).toBeLessThanOrEqual(60);
		});
	},
);
