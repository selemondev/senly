import type { PublicLogger } from "@senly/logger";
import type { RateLimitBucket, RateLimitConsumeResult } from "@senly/redis";

import { realClock } from "../context/clock";
import { getRedis } from "../redis";

export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

export const RATE_LIMIT_REDIS_RETRY_MS = 1_000;

let redisDownUntil: number | null = null;

const unlessRedisDown = async <T extends object>(
	call: () => Promise<T>,
	logger: Pick<PublicLogger, "logWarning">,
): Promise<T | null> => {
	const startedAt = realClock.now().getTime();
	if (redisDownUntil !== null) {
		if (startedAt < redisDownUntil) return null;
		redisDownUntil = startedAt + RATE_LIMIT_REDIS_TIMEOUT_MS;
	}
	const timeLimit = Promise.withResolvers<string>();
	const timer = setTimeout(
		() =>
			timeLimit.resolve(
				`Redis did not answer within ${RATE_LIMIT_REDIS_TIMEOUT_MS} ms.`,
			),
		RATE_LIMIT_REDIS_TIMEOUT_MS,
	);
	const answer = await Promise.race([call(), timeLimit.promise])
		.catch((error: unknown) =>
			error instanceof Error ? error.message : String(error),
		)
		.finally(() => clearTimeout(timer));
	if (typeof answer !== "string") {
		redisDownUntil = null;
		return answer;
	}
	if (redisDownUntil === null) {
		logger.logWarning(
			"Requests pass without rate limits until Redis answers the rate limiter again.",
			{
				domain: "runtime",
				action: "rate_limit.redis_unavailable",
				outcome: "degraded",
				error: { message: answer },
			},
		);
	}
	redisDownUntil = realClock.now().getTime() + RATE_LIMIT_REDIS_RETRY_MS;
	return null;
};

export class RateLimitStore {
	async consume(key: string, maxRequests: number, windowSeconds: number) {
		const redis = getRedis();
		return redis.consume(`rl:${key}`, maxRequests, windowSeconds);
	}

	consumeUnlessRedisDown(
		key: string,
		maxRequests: number,
		windowSeconds: number,
		logger: Pick<PublicLogger, "logWarning">,
	): Promise<RateLimitConsumeResult | null> {
		return unlessRedisDown(
			() => this.consume(key, maxRequests, windowSeconds),
			logger,
		);
	}

	consumeAllUnlessRedisDown(
		buckets: readonly RateLimitBucket[],
		logger: Pick<PublicLogger, "logWarning">,
	): Promise<RateLimitConsumeResult[] | null> {
		return unlessRedisDown(
			async () =>
				getRedis().consumeAll(
					buckets.map((bucket) => ({ ...bucket, key: `rl:${bucket.key}` })),
				),
			logger,
		);
	}

	async releaseUnlessRedisDown(
		keys: readonly string[],
		member: string,
		logger: Pick<PublicLogger, "logWarning">,
	): Promise<void> {
		const redis = getRedis();
		const release = redis.release?.bind(redis);
		if (!release) return;
		await unlessRedisDown(
			async () => Promise.all(keys.map((key) => release(`rl:${key}`, member))),
			logger,
		);
	}
}
