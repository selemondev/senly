import { createRateLimitMiddleware } from "../api/middlewares/rate-limit";
import type { RateLimiters } from "../types/redis";
import { RateLimitStore } from "./store";

export const createRateLimiters = (): RateLimiters => {
	const store = new RateLimitStore();

	return {
		read: createRateLimitMiddleware(store, "read"),
		create: createRateLimitMiddleware(store, "create"),
		update: createRateLimitMiddleware(store, "update"),
		delete: createRateLimitMiddleware(store, "delete"),
		billing: createRateLimitMiddleware(store, "billing"),
	};
};
