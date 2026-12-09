import type { SenlyOptions } from "@senly/core";
import type { RateLimitConsumeResult } from "@senly/redis";

type RedisClient = NonNullable<SenlyOptions["redis"]>;

type Entry = { value: unknown; expiresAt: number | null };

export const createMemoryRedis = (keyPrefix = "senly:"): RedisClient => {
	const entries = new Map<string, Entry>();
	const windows = new Map<string, { at: number; member: string }[]>();

	const read = (key: string): Entry | undefined => {
		const entry = entries.get(key);
		if (entry === undefined) return undefined;
		if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
			entries.delete(key);
			return undefined;
		}
		return entry;
	};

	// STRUCTURAL: In-memory cache stores arbitrary values supplied to RedisClient.set/setIfAbsent.
	const write = (key: string, value: unknown, ttlMs?: number): void => {
		entries.set(key, {
			value,
			expiresAt: ttlMs === undefined ? null : Date.now() + ttlMs,
		});
	};

	const consumeAll: RedisClient["consumeAll"] = async (buckets) => {
		const now = Date.now();
		const member = `${now}:${Math.random().toString(36).slice(2, 11)}`;
		const windowHits = buckets.map(({ key, windowSeconds }) =>
			(windows.get(key) ?? []).filter(
				({ at }) => at > now - windowSeconds * 1000,
			),
		);
		const admitted = buckets.every(
			({ maxRequests }, index) =>
				(windowHits[index] ?? []).length < maxRequests,
		);
		return buckets.map(({ key, maxRequests, windowSeconds }, index) => {
			const hits = windowHits[index] ?? [];
			const hasRoom = hits.length < maxRequests;
			if (admitted) hits.push({ at: now, member });
			windows.set(key, hits);
			return {
				admitted: hasRoom,
				count: hits.length,
				remaining: Math.max(0, maxRequests - hits.length),
				reset: (hits[0]?.at ?? now) + windowSeconds * 1000,
				...(admitted && { member }),
			};
		});
	};

	return {
		prefixKey: (key) => `${keyPrefix}${key}`,
		// SAFETY: Callers supply the type T matching the value previously stored under this key.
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
			const [result] = await consumeAll([{ key, maxRequests, windowSeconds }]);
			// SAFETY: consumeAll returns one result per bucket.
			return result as RateLimitConsumeResult;
		},
		consumeAll,
		release: async (key, member) => {
			windows.set(
				key,
				(windows.get(key) ?? []).filter((hit) => hit.member !== member),
			);
		},
		getRawClient: () => null,
	};
};
