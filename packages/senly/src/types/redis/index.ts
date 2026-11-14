import type { createRateLimitMiddleware } from "@/core/api/middlewares/rate-limit";

export type {
	RateLimitAction,
	RateLimitCategory,
	RateLimitConfig,
	RedisClient,
	RedisClientConfig,
} from "@senly/redis";

export interface RateLimiters {
	read: ReturnType<typeof createRateLimitMiddleware>;
	create: ReturnType<typeof createRateLimitMiddleware>;
	update: ReturnType<typeof createRateLimitMiddleware>;
	delete: ReturnType<typeof createRateLimitMiddleware>;
	validate: ReturnType<typeof createRateLimitMiddleware>;
}
