import { providerScope } from "../providers/scope";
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
	const scoped = providerScope.getStore()?.redis;
	if (scoped) return scoped;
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

export { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
export { upstashAdapter } from "@senly/redis/upstash-adapter";
export * from "./coordination";
