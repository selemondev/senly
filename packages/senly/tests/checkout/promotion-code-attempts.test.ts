import { setTimeout as delay } from "node:timers/promises";

import { ApiError } from "@senly/errors";
import type { RateLimitBucket } from "@senly/redis";
import { afterEach, describe, expect, it } from "vitest";

import {
	consumePromotionCodeAttempt,
	PROMOTION_CODE_ATTEMPT_LIMIT,
	releasePromotionCodeAttempt,
} from "@/core/checkout/promotion-code-attempts";
import { initializeRedis, resetRedis } from "@/core/redis";
import {
	RATE_LIMIT_REDIS_RETRY_MS,
	RATE_LIMIT_REDIS_TIMEOUT_MS,
} from "@/core/redis/store";
import type { RateLimitOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";

const redis = { answers: false, calls: 0, count: 0 };
const warnings: string[] = [];

const attempt = () =>
	consumePromotionCodeAttempt({
		sessionId: "cs_promo",
		paymentLinkId: null,
		request: undefined,
		options: {},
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

	it("refuses an attempt without a decision for every bucket", async () => {
		initializeRedis(partialFake<RedisClient>({ consumeAll: async () => [] }));
		await expect(attempt()).rejects.toMatchObject({
			errorCode: "SERVICE_UNAVAILABLE",
			statusCode: 503,
		});
	});

	it("refuses attempts during a timeout and counts attempts again once Redis answers", async () => {
		initializeRedis(
			partialFake<RedisClient>({
				async consumeAll(buckets: readonly RateLimitBucket[]) {
					redis.calls += 1;
					if (!redis.answers) return new Promise<never>(() => {});
					redis.count += 1;
					return buckets.map(({ maxRequests, windowSeconds }) => ({
						admitted: redis.count <= maxRequests,
						count: Math.min(redis.count, maxRequests),
						remaining: Math.max(0, maxRequests - redis.count),
						reset: Date.now() + windowSeconds * 1000,
					}));
				},
			}),
		);

		const started = performance.now();
		await expect(attempt()).rejects.toMatchObject({
			errorCode: "SERVICE_UNAVAILABLE",
			statusCode: 503,
		});
		const elapsedMs = performance.now() - started;
		expect(elapsedMs).toBeGreaterThanOrEqual(RATE_LIMIT_REDIS_TIMEOUT_MS - 50);
		expect(elapsedMs).toBeLessThan(2_000);
		await expect(attempt()).rejects.toMatchObject({
			errorCode: "SERVICE_UNAVAILABLE",
			statusCode: 503,
		});
		expect(redis.calls).toBe(1);
		expect(warnings).toEqual(["rate_limit.redis_unavailable"]);

		redis.answers = true;
		await delay(RATE_LIMIT_REDIS_RETRY_MS + 50);
		for (let count = 0; count < PROMOTION_CODE_ATTEMPT_LIMIT; count += 1) {
			await attempt();
		}
		let refused: unknown;
		try {
			await attempt();
		} catch (error) {
			refused = error;
		}
		expect(refused).toBeInstanceOf(ApiError);
		if (!(refused instanceof ApiError)) return;
		expect(refused.errorCode).toBe("RATE_LIMIT_EXCEEDED");
	});
});

describe("promotion code attempts across sessions", () => {
	afterEach(() => {
		resetRedis();
	});

	const countingRedis = () => {
		const sentKeys: string[][] = [];
		const windows = new Map<string, string[]>();
		initializeRedis(
			partialFake<RedisClient>({
				async consumeAll(buckets: readonly RateLimitBucket[]) {
					sentKeys.push(buckets.map(({ key }) => key));
					const member = `m${sentKeys.length}`;
					const admitted = buckets.every(
						({ key, maxRequests }) =>
							(windows.get(key)?.length ?? 0) < maxRequests,
					);
					return buckets.map(({ key, maxRequests, windowSeconds }) => {
						const hits = windows.get(key) ?? [];
						const hasRoom = hits.length < maxRequests;
						if (admitted) hits.push(member);
						windows.set(key, hits);
						return {
							admitted: hasRoom,
							count: hits.length,
							remaining: Math.max(0, maxRequests - hits.length),
							reset: Date.now() + windowSeconds * 1000,
							...(admitted && { member }),
						};
					});
				},
			}),
		);
		return sentKeys;
	};

	const from = (address: string) =>
		new Request("http://localhost:3000/", {
			headers: { "cf-connecting-ip": address },
		});

	const attemptMany = async (
		count: number,
		code: "valid" | "wrong",
		input: (n: number) => {
			sessionId: string;
			paymentLinkId: string | null;
			request: Request | undefined;
		},
		rateLimit?: RateLimitOptions,
	) => {
		const outcomes: string[] = [];
		const logged: string[] = [];
		const logger = {
			logWarning: (_message: string, fields?: { action?: string }) => {
				logged.push(fields?.action ?? "");
			},
		};
		for (let n = 0; n < count; n += 1) {
			try {
				const reservation = await consumePromotionCodeAttempt({
					...input(n),
					options: { trustedIpHeaders: ["cf-connecting-ip"], rateLimit },
					requestId: "req_promo",
					logger,
				});
				if (code === "valid") {
					await releasePromotionCodeAttempt(reservation, logger);
				}
				outcomes.push("counted");
			} catch (error) {
				outcomes.push(
					error instanceof ApiError ? error.errorCode : String(error),
				);
			}
		}
		return { outcomes, logged };
	};

	const counted = (count: number) =>
		Array.from({ length: count }, () => "counted");

	it("lets rateLimit.promotionCodeFailures raise the payment link limit to 200 failed codes", async () => {
		countingRedis();

		const { outcomes } = await attemptMany(
			201,
			"wrong",
			(n) => ({
				sessionId: `cs_busy_link_${n}`,
				paymentLinkId: "plink_busy",
				request: undefined,
			}),
			{ promotionCodeFailures: { perPaymentLink: 200 } },
		);

		expect(outcomes).toEqual([...counted(200), "RATE_LIMIT_EXCEEDED"]);
	});

	it("lets rateLimit.promotionCodeFailures set the per-IP limit to 3 failed codes", async () => {
		countingRedis();

		const { outcomes } = await attemptMany(
			4,
			"wrong",
			(n) => ({
				sessionId: `cs_shared_ip_${n}`,
				paymentLinkId: null,
				request: from("203.0.113.42"),
			}),
			{ promotionCodeFailures: { perClient: 3 } },
		);

		expect(outcomes).toEqual([...counted(3), "RATE_LIMIT_EXCEEDED"]);
	});

	it("limits a payment link to 50 failed codes when the route runs without a Request", async () => {
		countingRedis();

		const { outcomes } = await attemptMany(51, "wrong", (n) => ({
			sessionId: `cs_inprocess_${n}`,
			paymentLinkId: "plink_inprocess",
			request: undefined,
		}));

		expect(outcomes).toEqual([...counted(50), "RATE_LIMIT_EXCEEDED"]);
	});

	it("never blocks callers whose client IP cannot be read", async () => {
		countingRedis();

		const { outcomes } = await attemptMany(20, "wrong", (n) => ({
			sessionId: `cs_no_ip_${n}`,
			paymentLinkId: null,
			request: from(`198.51.100.${n}:4433`),
		}));

		expect(outcomes).toEqual(counted(20));
	});

	it("sends the session, IP and link keys under one Redis Cluster hash tag", async () => {
		const sentKeys = countingRedis();
		const hashTag = (key: string) => {
			const open = key.indexOf("{");
			const close = key.indexOf("}", open + 1);
			return open !== -1 && close > open + 1 ? key.slice(open + 1, close) : key;
		};

		await attemptMany(1, "wrong", () => ({
			sessionId: "cs_tagged",
			paymentLinkId: "plink_tagged",
			request: from("203.0.113.40"),
		}));

		expect(sentKeys.map((keys) => keys.map(hashTag))).toEqual([
			["promotion-code", "promotion-code", "promotion-code"],
		]);
	});

	it("keeps every limit on and counts valid codes when the Redis client has no release", async () => {
		countingRedis();

		const result = await attemptMany(16, "valid", (n) => ({
			sessionId: `cs_no_release_${n}`,
			paymentLinkId: null,
			request: from("203.0.113.41"),
		}));

		expect(result).toEqual({
			outcomes: [...counted(15), "RATE_LIMIT_EXCEEDED"],
			logged: [],
		});
	});
});
