import type { SenlyOptions } from "@senly/core";

type RedisClient = NonNullable<SenlyOptions["redis"]>;

type Entry = { value: unknown; expiresAt: number | null };

/** The redis surface core needs, kept in worker memory; the demo has no redis and no second process to share with. */
export const createMemoryRedis = (keyPrefix = "senly:"): RedisClient => {
	const entries = new Map<string, Entry>();
	const windows = new Map<string, number[]>();

	const read = (key: string): Entry | undefined => {
		const entry = entries.get(key);
		if (entry === undefined) return undefined;
		if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
			entries.delete(key);
			return undefined;
		}
		return entry;
	};

	const write = (key: string, value: unknown, ttlMs?: number): void => {
		entries.set(key, {
			value,
			expiresAt: ttlMs === undefined ? null : Date.now() + ttlMs,
		});
	};

	return {
		prefixKey: (key) => `${keyPrefix}${key}`,
		get: async <T>(key: string) => (read(key)?.value ?? null) as T | null,
		set: async (key, value, ttlMs) => write(key, value, ttlMs),
		setIfAbsent: async (key, value, ttlMs) => {
			if (read(key) !== undefined) return false;
			write(key, value, ttlMs);
			return true;
		},
		delIfValue: async (key, value) => {
			if (read(key)?.value !== value) return false;
			entries.delete(key);
			return true;
		},
		del: async (key) => {
			entries.delete(key);
		},
		consume: async (key, maxRequests, windowSeconds) => {
			const now = Date.now();
			const windowStart = now - windowSeconds * 1000;
			const hits = (windows.get(key) ?? []).filter((at) => at > windowStart);
			const admitted = hits.length < maxRequests;
			if (admitted) hits.push(now);
			windows.set(key, hits);
			return {
				admitted,
				count: hits.length,
				remaining: Math.max(0, maxRequests - hits.length),
				reset: (hits[0] ?? now) + windowSeconds * 1000,
			};
		},
		getRawClient: () => null,
	};
};
