import type { createRateLimitMiddleware } from "@/core/api/middlewares/rate-limit";

// The Redis client contract lives in /redis.
// Re-exported here so existing `@/core/types/redis` import sites keep working.
export type {
	RateLimitAction,
	RateLimitCategory,
	RateLimitConfig,
	RedisClient,
	RedisClientConfig,
} from "@senly/redis";

// RateLimiters is wired to the app's rate-limit middleware, so it stays in core
// (it is not part of the portable adapter contract).
export interface RateLimiters {
	read: ReturnType<typeof createRateLimitMiddleware>;
	create: ReturnType<typeof createRateLimitMiddleware>;
	update: ReturnType<typeof createRateLimitMiddleware>;
	delete: ReturnType<typeof createRateLimitMiddleware>;
	billing: ReturnType<typeof createRateLimitMiddleware>;
}
