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

interface IORedisClient {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<"OK">;
	set(key: string, value: string, px: "PX", ms: number): Promise<"OK">;
	set(
		key: string,
		value: string,
		px: "PX",
		ms: number,
		nx: "NX",
	): Promise<"OK" | null>;
	del(...keys: string[]): Promise<number>;
	// STRUCTURAL: matches the foreign ioredis `eval` signature, whose Lua reply type is `Promise<unknown>`.
	eval(
		script: string,
		numberOfKeys: number,
		...args: Array<string>
	): Promise<unknown>;
}

export const ioRedisAdapter = (
	config: RedisClientConfig<IORedisClient>,
): RedisClient<IORedisClient> => {
	const { client, keyPrefix = "senly:" } = config;

	const prefixKey = (key: string) => `${keyPrefix}${key}`;

	const consumeAll = async (
		buckets: readonly RateLimitBucket[],
	): Promise<RateLimitConsumeResult[]> => {
		const now = Date.now();
		const member = `${now}:${Math.random().toString(36).slice(2, 11)}`;
		// SAFETY: RATE_LIMIT_CONSUME_SCRIPT replies with four integers per key.
		const reply = (await client.eval(
			RATE_LIMIT_CONSUME_SCRIPT,
			buckets.length,
			...buckets.map(({ key }) => prefixKey(key)),
			String(now),
			member,
			...buckets.flatMap(({ maxRequests, windowSeconds }) => [
				String(windowSeconds * 1000),
				String(maxRequests),
			]),
		)) as number[];
		return parseRateLimitScriptResults(reply, member);
	};

	return {
		prefixKey,
		async get<T>(key: string): Promise<T | null> {
			const data = await client.get(prefixKey(key));
			if (!data) return null;
			// SAFETY: Values stored via `set<T>` are JSON-serialized; callers supply the matching type `T`.
			return JSON.parse(data) as T;
		},

		async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
			const prefixedKey = prefixKey(key);
			const stringValue = JSON.stringify(value);

			if (ttlMs) {
				await client.set(prefixedKey, stringValue, "PX", ttlMs);
			} else {
				await client.set(prefixedKey, stringValue);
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
			return (
				(await client.eval(COMPARE_AND_SET, 1, prefixKey(key), ...args)) === 1
			);
		},
		async setIfAbsent<T>(
			key: string,
			value: T,
			ttlMs: number,
		): Promise<boolean> {
			const result = await client.set(
				prefixKey(key),
				JSON.stringify(value),
				"PX",
				ttlMs,
				"NX",
			);
			return result === "OK";
		},
		async del(key: string): Promise<void> {
			await client.del(prefixKey(key));
		},
		async delIfValue<T>(key: string, value: T): Promise<boolean> {
			const result = await client.eval(
				`
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        end
        return 0
        `,
				1,
				prefixKey(key),
				JSON.stringify(value),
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
			await client.eval(RATE_LIMIT_RELEASE_SCRIPT, 1, prefixKey(key), member);
		},
		async heartbeatSet(
			key: string,
			instanceId: string,
			expiresAtMs: number,
			ttlMs: number,
		): Promise<void> {
			await client.eval(
				HEARTBEAT_SET_SCRIPT,
				1,
				prefixKey(key),
				instanceId,
				String(expiresAtMs),
				String(ttlMs),
			);
		},
		async heartbeatDel(key: string, instanceId: string): Promise<void> {
			await client.eval(HEARTBEAT_DEL_SCRIPT, 1, prefixKey(key), instanceId);
		},
		async heartbeatActive(key: string, nowMs: number): Promise<boolean> {
			const result = await client.eval(
				HEARTBEAT_ACTIVE_SCRIPT,
				1,
				prefixKey(key),
				String(nowMs),
			);
			return result === 1;
		},
		getRawClient: () => client,
	};
};
