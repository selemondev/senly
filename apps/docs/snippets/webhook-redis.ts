import type { WebhookReceiptStore } from "@senlys/webhooks";
import { Redis } from "ioredis";

export const redis = new Redis(process.env.REDIS_URL!);

export const store: WebhookReceiptStore = {
	async get(key) {
		const value = await redis.get(key);
		return value === null ? null : JSON.parse(value);
	},

	async setIfAbsent(key, value, ttlMs) {
		const reply = await redis.set(
			key,
			JSON.stringify(value),
			"PX",
			ttlMs,
			"NX",
		);
		return reply === "OK";
	},

	async delIfValue(key, value) {
		const deleted = await redis.eval(
			`if redis.call("GET", KEYS[1]) == ARGV[1] then
				return redis.call("DEL", KEYS[1])
			end
			return 0`,
			1,
			key,
			JSON.stringify(value),
		);
		return deleted === 1;
	},
};
