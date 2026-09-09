/**
 * Real-Redis admission tests for the atomic, bounded sliding-window limiter.
 * Exercises the ioRedisAdapter against a throwaway `redis:7-alpine` container.
 *
 *   node --import tsx --test src/core/redis/rate-limit.integration.test.ts
 */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = redisUnavailableReason();

describe(
	"rate-limit atomic bounded admission (real Redis)",
	{
		skip: skip ?? false,
	},
	() => {
		let redis: TestRedis;
		let raw: Redis;
		let adapter: ReturnType<typeof ioRedisAdapter>;

		const uniqueKey = (label: string) =>
			`test:${label}:${Math.random().toString(36).slice(2, 10)}`;

		before(async () => {
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			adapter = ioRedisAdapter({ client: raw as never, keyPrefix: "rl-test:" });
		});

		after(async () => {
			raw.disconnect();
			await redis.teardown();
		});

		it("admits below and at the limit, then rejects the first over-limit request", async () => {
			const key = uniqueKey("limit");
			const results = [];
			for (let i = 0; i < 6; i += 1) {
				results.push(await adapter.consume(key, 5, 60));
			}

			assert.deepEqual(
				results.slice(0, 5).map((r) => r.admitted),
				[true, true, true, true, true],
			);
			assert.equal(results[5]!.admitted, false);
			assert.equal(results[5]!.count, 5);
			assert.equal(results[5]!.remaining, 0);
		});

		it("keeps cardinality bounded under thousands of rejected requests", async () => {
			const key = uniqueKey("bounded");
			for (let i = 0; i < 5; i += 1) {
				await adapter.consume(key, 5, 60);
			}

			for (let i = 0; i < 2000; i += 1) {
				const result = await adapter.consume(key, 5, 60);
				assert.equal(result.admitted, false);
			}

			const cardinality = await raw.zcard(adapter.prefixKey(key));
			assert.equal(cardinality, 5);
		});

		it("removes expired members so a slot frees after the window", async () => {
			const key = uniqueKey("expiry");
			const first = await adapter.consume(key, 1, 1);
			assert.equal(first.admitted, true);

			const second = await adapter.consume(key, 1, 1);
			assert.equal(second.admitted, false);

			await new Promise((resolve) => setTimeout(resolve, 1100));

			const third = await adapter.consume(key, 1, 1);
			assert.equal(third.admitted, true);
			assert.equal(third.count, 1);
		});

		it("never admits more than the limit under concurrency", async () => {
			const key = uniqueKey("concurrent");
			const attempts = 50;
			const results = await Promise.all(
				Array.from({ length: attempts }, () => adapter.consume(key, 5, 60)),
			);

			const admitted = results.filter((r) => r.admitted).length;
			assert.equal(admitted, 5);

			const cardinality = await raw.zcard(adapter.prefixKey(key));
			assert.equal(cardinality, 5);
		});

		it("keeps independent keys independent", async () => {
			const keyA = uniqueKey("a");
			const keyB = uniqueKey("b");

			// Exhaust key A's window.
			for (let i = 0; i < 3; i += 1) await adapter.consume(keyA, 3, 60);
			assert.equal((await adapter.consume(keyA, 3, 60)).admitted, false);

			// Key B is unaffected.
			assert.equal((await adapter.consume(keyB, 3, 60)).admitted, true);
		});

		it("sets a key TTL and reports an exact-ish next-admission timestamp", async () => {
			const key = uniqueKey("ttl");
			const before = Date.now();
			for (let i = 0; i < 3; i += 1) await adapter.consume(key, 3, 60);
			const rejected = await adapter.consume(key, 3, 60);
			const after = Date.now();

			assert.equal(rejected.admitted, false);
			// reset = oldest member + window, so it sits in (before, before + window].
			assert.ok(
				rejected.reset > before,
				`reset ${rejected.reset} <= before ${before}`,
			);
			assert.ok(
				rejected.reset <= after + 60_000,
				`reset ${rejected.reset} too far in the future`,
			);

			const ttl = await raw.ttl(adapter.prefixKey(key));
			assert.ok(ttl > 0 && ttl <= 60, `ttl ${ttl} out of range`);
		});
	},
);
