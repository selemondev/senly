import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { PublicLogger } from "@senly/logger";
import type { RateLimitBucket, RateLimitConsumeResult } from "@senly/redis";

import { realClock } from "../context/clock";
import { getRedis } from "../redis";

export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

export const RATE_LIMIT_REDIS_RETRY_MS = 1_000;

let redisDownUntil: number | null = null;

const unavailable = () =>
	new ApiError(
		SENLY_BASE_ERROR_CODES.SERVICE_UNAVAILABLE.message,
		"SERVICE_UNAVAILABLE",
		503,
	);

const hasDecision = (
	result: RateLimitConsumeResult | null | undefined,
): result is RateLimitConsumeResult =>
	result?.admitted === true || result?.admitted === false;

const unlessRedisDown = async <T>(
	call: () => Promise<T>,
	logger: Pick<PublicLogger, "logWarning">,
): Promise<T | null> => {
	const startedAt = realClock.now().getTime();
	if (redisDownUntil !== null) {
		if (startedAt < redisDownUntil) return null;
		redisDownUntil = startedAt + RATE_LIMIT_REDIS_TIMEOUT_MS;
	}
	const timeLimit = Promise.withResolvers<null>();
	const timer = setTimeout(
		() => timeLimit.resolve(null),
		RATE_LIMIT_REDIS_TIMEOUT_MS,
	);
	let answer: T | null;
	try {
		answer = await Promise.race([call(), timeLimit.promise]);
	} catch {
		answer = null;
	} finally {
		clearTimeout(timer);
	}
	if (answer !== null) {
		redisDownUntil = null;
		return answer;
	}
	if (redisDownUntil === null) {
		logger.logWarning(
			"Rate-limited requests return 503 until Redis answers the rate limiter again.",
			{
				domain: "runtime",
				action: "rate_limit.redis_unavailable",
				outcome: "degraded",
			},
		);
	}
	redisDownUntil = realClock.now().getTime() + RATE_LIMIT_REDIS_RETRY_MS;
	return null;
};

export class RateLimitStore {
	async consume(
		key: string,
		maxRequests: number,
		windowSeconds: number,
		logger: Pick<PublicLogger, "logWarning">,
	): Promise<RateLimitConsumeResult> {
		const result = await unlessRedisDown(
			() => getRedis().consume(`rl:${key}`, maxRequests, windowSeconds),
			logger,
		);
		if (!hasDecision(result)) throw unavailable();
		return result;
	}

	async consumeAll(
		buckets: readonly RateLimitBucket[],
		logger: Pick<PublicLogger, "logWarning">,
	): Promise<RateLimitConsumeResult[]> {
		const results = await unlessRedisDown(
			() =>
				getRedis().consumeAll(
					buckets.map((bucket) => ({ ...bucket, key: `rl:${bucket.key}` })),
				),
			logger,
		);
		if (!results || buckets.some((_, index) => !hasDecision(results[index]))) {
			throw unavailable();
		}
		return results;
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
