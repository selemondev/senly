import type {
	RateLimitConsumeResult,
	RedisClient,
	RedisClientConfig,
} from "./index.js";
import { RATE_LIMIT_CONSUME_SCRIPT } from "./rate-limit-script.js";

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

	return {
		prefixKey,
		async get<T>(key: string): Promise<T | null> {
			const data = await client.get(prefixKey(key));
			if (!data) return null;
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
			const now = Date.now();
			const windowMs = windowSeconds * 1000;
			const member = `${now}:${Math.random().toString(36).slice(2, 11)}`;
			const prefixedKey = prefixKey(key);

			const [admitted, count, remaining, reset] = (await client.eval(
				RATE_LIMIT_CONSUME_SCRIPT,
				1,
				prefixedKey,
				String(now),
				String(windowMs),
				String(maxRequests),
				member,
			)) as [number, number, number, number];

			return { admitted: admitted === 1, count, remaining, reset };
		},
		getRawClient: () => client,
	};
};
