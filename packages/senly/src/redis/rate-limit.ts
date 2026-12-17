import { createRateLimitMiddleware } from "../api/middlewares/rate-limit";
import type { SenlyOptions } from "../types/init";
import type { RateLimiters } from "../types/redis";
import { RateLimitStore } from "./store";

export const createRateLimiters = (
	options: Pick<SenlyOptions, "rateLimit">,
): RateLimiters => {
	const store = new RateLimitStore();
	const { rateLimit } = options;

	return {
		read: createRateLimitMiddleware(store, "read", rateLimit),
		create: createRateLimitMiddleware(store, "create", rateLimit),
		update: createRateLimitMiddleware(store, "update", rateLimit),
		delete: createRateLimitMiddleware(store, "delete", rateLimit),
		validate: createRateLimitMiddleware(store, "validate", rateLimit),
	};
};
