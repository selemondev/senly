import { getRedis } from "../redis";

export class RateLimitStore {
	async consume(key: string, maxRequests: number, windowSeconds: number) {
		const redis = getRedis();
		return redis.consume(`rl:${key}`, maxRequests, windowSeconds);
	}
}
