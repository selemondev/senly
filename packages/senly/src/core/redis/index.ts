import type { RedisClient } from "../types/redis";

let instance: RedisClient | null = null;

export const initializeRedis = (client: RedisClient): RedisClient => {
	if (instance) {
		throw new Error("Redis already initialized");
	}
	instance = client;
	return instance;
};

export const getRedis = (): RedisClient => {
	if (!instance) {
		throw new Error(
			"Redis not initialized. Pass a Redis instance to createSenly().",
		);
	}
	return instance;
};

export const resetRedis = (): void => {
	instance = null;
};

// Provider adapters live in /redis subpaths; re-exported for backwards-compat.
export { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
export { upstashAdapter } from "@senly/redis/upstash-adapter";
export * from "./coordination";
