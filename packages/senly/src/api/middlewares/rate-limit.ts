import { ApiError } from "@senly/errors";

import type { RateLimitStore } from "@/core/redis/store";
import type { RateLimitOptions } from "@/core/types/init";
import type { RateLimitCategory, RateLimitConfig } from "@/core/types/redis";
import { getTrustedRequestIp } from "@/core/utils/request-ip";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

import { createPaymentMiddleware } from "./middleware";

const DEFAULT_LIMITS: Record<RateLimitCategory, RateLimitConfig> = {
	read: { maxRequests: 500, windowSeconds: 60 },
	create: { maxRequests: 200, windowSeconds: 60 },
	update: { maxRequests: 200, windowSeconds: 60 },
	delete: { maxRequests: 100, windowSeconds: 60 },
	billing: { maxRequests: 50, windowSeconds: 60 },
} as const;

/** Human-readable, config-derived window unit ("minute", "2 hours", "5 seconds"). */
export const describeWindow = (seconds: number): string => {
	if (seconds % 3600 === 0) {
		const hours = seconds / 3600;
		return hours === 1 ? "hour" : `${hours} hours`;
	}
	if (seconds % 60 === 0) {
		const minutes = seconds / 60;
		return minutes === 1 ? "minute" : `${minutes} minutes`;
	}
	return seconds === 1 ? "second" : `${seconds} seconds`;
};

export const formatRateLimitMessage = (
	maxRequests: number,
	windowSeconds: number,
): string =>
	`Rate limit exceeded. Maximum ${maxRequests} requests per ${describeWindow(windowSeconds)}.`;

/**
 * The `Retry-After` for a rejection, in whole seconds. Never zero or negative:
 * capacity opens at `resetSeconds`, so a client retrying now must wait at least
 * one second. `resetSeconds` is already ceil-rounded from the exact epoch-ms.
 */
export const computeRateLimitRetryAfter = (
	resetSeconds: number,
	nowSeconds: number,
): number => Math.max(1, resetSeconds - nowSeconds);

/** Present only when the request was counted against a bucket. */
export type RateLimitResult = {
	rateLimit?: {
		limit: number;
		remaining: number;
		reset: number;
		category: string;
	};
};

/**
 * Limits HTTP requests per client IP under `key`. Falls back to one bucket shared by
 * every caller when no trusted header yields an IP. Calls without a request are the
 * merchant's own in-process `senly.api.*` calls and are never limited.
 */
export const createSlidingWindowRateLimitMiddleware = (
	store: RateLimitStore,
	key: string,
	config: RateLimitConfig,
	enabled = true,
) =>
	createPaymentMiddleware(async (ctx): Promise<RateLimitResult> => {
		if (!enabled || !ctx.request) {
			return {};
		}

		const clientIp = getTrustedRequestIp(
			ctx.request.headers,
			ctx.context.options,
		);
		const { maxRequests, windowSeconds } = config;
		const { admitted, remaining, reset } = await store.consume(
			clientIp ? `${key}:${clientIp}` : key,
			maxRequests,
			windowSeconds,
		);
		const resetSeconds = Math.ceil(reset / 1000);

		const headers: Record<string, string> = {
			"X-RateLimit-Limit": maxRequests.toString(),
			"X-RateLimit-Remaining": remaining.toString(),
			"X-RateLimit-Reset": resetSeconds.toString(),
		};

		if (!admitted) {
			const now = getCurrentUnixTimestamp();
			const retryAfter = computeRateLimitRetryAfter(resetSeconds, now);
			const error = new ApiError(
				formatRateLimitMessage(maxRequests, windowSeconds),
				"RATE_LIMIT_EXCEEDED",
				429,
				{
					limit: maxRequests,
					remaining: 0,
					reset: resetSeconds,
					retry_after: retryAfter,
					category: key,
				},
				ctx.context.requestId,
				Date.now(),
			);
			// Headers set on this middleware's context are dropped when it throws, so the
			// error carries them to the response the router's onError builds.
			error.headers = { ...headers, "Retry-After": retryAfter.toString() };
			throw error;
		}

		for (const [name, value] of Object.entries(headers)) {
			ctx.setHeader(name, value);
		}

		return {
			rateLimit: {
				limit: maxRequests,
				remaining,
				reset: resetSeconds,
				category: key,
			},
		};
	});

export const createRateLimitMiddleware = (
	store: RateLimitStore,
	category: RateLimitCategory,
	options?: RateLimitOptions,
) =>
	createSlidingWindowRateLimitMiddleware(
		store,
		category,
		options?.limits?.[category] ?? DEFAULT_LIMITS[category],
		options?.enabled,
	);
