import type { PublicLogger } from "@senly/logger";
import type { RateLimitBucket, RateLimitConsumeResult } from "@senly/redis";

import { realClock } from "../context/clock";
import { getRedis } from "../redis";

export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

export const RATE_LIMIT_REDIS_RETRY_MS = 1_000;

let redisDownUntil: number | null = null;

type TimedRedisResult<T> =
	| { ok: true; value: T }
	| { ok: false; message: string };

const unlessRedisDown = async <T>(
	call: () => Promise<T>,
	logger: Pick<PublicLogger, "logWarning">,
): Promise<T | null> => {
	const startedAt = realClock.now().getTime();
	if (redisDownUntil !== null) {
		if (startedAt < redisDownUntil) return null;
		redisDownUntil = startedAt + RATE_LIMIT_REDIS_TIMEOUT_MS;
	}
	const timeLimit = Promise.withResolvers<TimedRedisResult<T>>();
	const timer = setTimeout(
		() =>
			timeLimit.resolve({
				ok: false,
				message: `Redis did not answer within ${RATE_LIMIT_REDIS_TIMEOUT_MS} ms.`,
			}),
		RATE_LIMIT_REDIS_TIMEOUT_MS,
	);
	let answer: TimedRedisResult<T>;
	try {
		answer = await Promise.race([
			call().then((value): TimedRedisResult<T> => ({ ok: true, value })),
			timeLimit.promise,
		]);
	} catch (error) {
		answer = {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
		};
	} finally {
		clearTimeout(timer);
	}
	if (answer.ok) {
		redisDownUntil = null;
		return answer.value;
	}
	if (redisDownUntil === null) {
		logger.logWarning(
			"Requests pass without rate limits until Redis answers the rate limiter again.",
			{
				domain: "runtime",
				action: "rate_limit.redis_unavailable",
				outcome: "degraded",
				error: { message: answer.message },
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
