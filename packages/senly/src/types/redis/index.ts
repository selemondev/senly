import type { createRateLimitMiddleware } from "@/core/api/middlewares/rate-limit";

// Re-exported so existing `@/core/types/redis` imports keep working.
export type {
	RateLimitAction,
	RateLimitCategory,
	RateLimitConfig,
	RedisClient,
	RedisClientConfig,
} from "@senly/redis";

// Stays in core because it wraps the app's rate-limit middleware.
export interface RateLimiters {
	read: ReturnType<typeof createRateLimitMiddleware>;
	create: ReturnType<typeof createRateLimitMiddleware>;
	update: ReturnType<typeof createRateLimitMiddleware>;
	delete: ReturnType<typeof createRateLimitMiddleware>;
	billing: ReturnType<typeof createRateLimitMiddleware>;
}
