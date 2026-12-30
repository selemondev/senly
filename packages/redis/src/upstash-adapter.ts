import { COMPARE_AND_SET } from "./compare-and-set.js";
import {
	HEARTBEAT_ACTIVE_SCRIPT,
	HEARTBEAT_DEL_SCRIPT,
	HEARTBEAT_SET_SCRIPT,
} from "./heartbeat-script.js";
import type {
	RateLimitBucket,
	RateLimitConsumeResult,
	RedisClient,
	RedisClientConfig,
} from "./index.js";
import {
	parseRateLimitScriptResults,
	RATE_LIMIT_CONSUME_SCRIPT,
	RATE_LIMIT_RELEASE_SCRIPT,
} from "./rate-limit-script.js";

interface UpstashRedisClient {
	get<T = unknown>(key: string): Promise<T | null>;
	set<T = unknown>(
		key: string,
		value: T,
		options?: { px?: number; ex?: number; nx?: boolean },
	): Promise<"OK" | T | null>;
	del(...keys: string[]): Promise<number>;
	eval<T = unknown>(
		script: string,
		keys: string[],
		args: unknown[],
	): Promise<T>;
}

export const upstashAdapter = (
	config: RedisClientConfig<UpstashRedisClient>,
): RedisClient<UpstashRedisClient> => {
	const { client, keyPrefix = "senly:" } = config;

	const prefixKey = (key: string) => `${keyPrefix}${key}`;

	const consumeAll = async (
		buckets: readonly RateLimitBucket[],
	): Promise<RateLimitConsumeResult[]> => {
		const now = Date.now();
		const member = `${now}:${Math.random().toString(36).slice(2, 11)}`;
		const reply = await client.eval<number[]>(
			RATE_LIMIT_CONSUME_SCRIPT,
			buckets.map(({ key }) => prefixKey(key)),
			[
				now,
				member,
				...buckets.flatMap(({ maxRequests, windowSeconds }) => [
					windowSeconds * 1000,
					maxRequests,
				]),
			],
		);
		return parseRateLimitScriptResults(reply, member);
	};

	return {
		prefixKey,

		async get<T>(key: string): Promise<T | null> {
			return client.get<T>(prefixKey(key));
		},

		async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
			const prefixedKey = prefixKey(key);

			if (ttlMs) {
				await client.set(prefixedKey, value, { px: ttlMs });
			} else {
				await client.set(prefixedKey, value);
			}
		},
		async compareAndSet<T>(
			key: string,
			expected: T | null,
			next: T,
			ttlMs: number,
		): Promise<boolean> {
			const args = [
				expected === null ? "" : JSON.stringify(expected),
				JSON.stringify(next),
				String(ttlMs),
			];
			return (await client.eval(COMPARE_AND_SET, [prefixKey(key)], args)) === 1;
		},
		async setIfAbsent<T>(
			key: string,
			value: T,
			ttlMs: number,
		): Promise<boolean> {
			const result = await client.set(prefixKey(key), value, {
				px: ttlMs,
				nx: true,
			});
			return result === "OK";
		},

		async del(key: string): Promise<void> {
			await client.del(prefixKey(key));
		},
		async delIfValue<T>(key: string, value: T): Promise<boolean> {
			const result = await client.eval<number>(
				`
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        end
        return 0
        `,
				[prefixKey(key)],
				[value],
			);
			return result === 1;
		},

		async consume(
			key: string,
			maxRequests: number,
			windowSeconds: number,
		): Promise<RateLimitConsumeResult> {
			const [result] = await consumeAll([{ key, maxRequests, windowSeconds }]);
			// SAFETY: consumeAll returns one result per bucket.
			return result as RateLimitConsumeResult;
		},
		consumeAll,
		async release(key: string, member: string): Promise<void> {
			await client.eval(RATE_LIMIT_RELEASE_SCRIPT, [prefixKey(key)], [member]);
		},
		async heartbeatSet(
			key: string,
			instanceId: string,
			expiresAtMs: number,
			ttlMs: number,
		): Promise<void> {
			await client.eval(
				HEARTBEAT_SET_SCRIPT,
				[prefixKey(key)],
				[instanceId, String(expiresAtMs), String(ttlMs)],
			);
		},
		async heartbeatDel(key: string, instanceId: string): Promise<void> {
			await client.eval(HEARTBEAT_DEL_SCRIPT, [prefixKey(key)], [instanceId]);
		},
		async heartbeatActive(key: string, nowMs: number): Promise<boolean> {
			const result = await client.eval<number>(
				HEARTBEAT_ACTIVE_SCRIPT,
				[prefixKey(key)],
				[String(nowMs)],
			);
			return result === 1;
		},
		getRawClient: () => client,
	};
};
