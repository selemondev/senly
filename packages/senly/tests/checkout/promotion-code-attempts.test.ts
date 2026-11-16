import { setTimeout as delay } from "node:timers/promises";

import { ApiError } from "@senly/errors";
import { afterEach, describe, expect, it } from "vitest";

import {
	consumePromotionCodeAttempt,
	PROMOTION_CODE_ATTEMPT_LIMIT,
} from "@/core/checkout/promotion-code-attempts";
import { initializeRedis, resetRedis } from "@/core/redis";
import {
	RATE_LIMIT_REDIS_RETRY_MS,
	RATE_LIMIT_REDIS_TIMEOUT_MS,
} from "@/core/redis/store";
import type { RedisClient } from "@/core/types/redis";

const redis = { answers: false, calls: 0, count: 0 };
const warnings: string[] = [];

const attempt = () =>
	consumePromotionCodeAttempt({
		sessionId: "cs_promo",
		enabled: true,
		requestId: "req_promo",
		logger: {
			logWarning: (_message, fields) => {
				warnings.push(fields?.action ?? "");
			},
		},
	});

describe("promotion code attempts while Redis does not answer", () => {
	afterEach(() => {
		resetRedis();
	});

	it("lets an attempt through after the time limit and counts attempts again once Redis answers", async () => {
		initializeRedis({
			async consume(_key: string, maxRequests: number, windowSeconds: number) {
				redis.calls += 1;
				if (!redis.answers) return new Promise<never>(() => {});
				redis.count += 1;
				return {
					admitted: redis.count <= maxRequests,
					count: Math.min(redis.count, maxRequests),
					remaining: Math.max(0, maxRequests - redis.count),
					reset: Date.now() + windowSeconds * 1000,
				};
			},
		} as unknown as RedisClient);

		const started = performance.now();
		await expect(attempt()).resolves.toBeUndefined();
		const elapsedMs = performance.now() - started;
		expect(elapsedMs).toBeGreaterThanOrEqual(RATE_LIMIT_REDIS_TIMEOUT_MS - 50);
		expect(elapsedMs).toBeLessThan(2_000);
		await expect(attempt()).resolves.toBeUndefined();
		expect(redis.calls).toBe(1);
		expect(warnings).toEqual(["rate_limit.redis_unavailable"]);

		redis.answers = true;
		await delay(RATE_LIMIT_REDIS_RETRY_MS + 50);
		for (let count = 0; count < PROMOTION_CODE_ATTEMPT_LIMIT; count += 1) {
			await attempt();
		}
		const refused = await attempt().catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ApiError);
		expect((refused as ApiError).errorCode).toBe("RATE_LIMIT_EXCEEDED");
	});
});
