import { ApiError } from "@senly/errors";

import { realClock } from "@/core/context/clock";
import { isSimulatorRequest } from "@/core/providers/daraja/simulator/deliver";
import type { RateLimitStore } from "@/core/redis/store";
import type { RateLimitOptions } from "@/core/types/init";
import type { RateLimitCategory, RateLimitConfig } from "@/core/types/redis";
import {
	getTrustedRequestIp,
	resolveTrustedIpHeaders,
	toRateLimitClientId,
} from "@/core/utils/request-ip";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

import { createPaymentMiddleware } from "./middleware";

const DEFAULT_LIMITS: Record<RateLimitCategory, RateLimitConfig> = {
	read: { maxRequests: 500, windowSeconds: 60 },
	create: { maxRequests: 200, windowSeconds: 60 },
	update: { maxRequests: 200, windowSeconds: 60 },
	delete: { maxRequests: 100, windowSeconds: 60 },
	billing: { maxRequests: 50, windowSeconds: 60 },
} as const;

export const RATE_LIMIT_CATEGORIES: ReadonlySet<string> = new Set(
	Object.keys(DEFAULT_LIMITS),
);

// Instance loggers that already reported a request with no usable client IP; keyed by
// logger because the router copies the instance context for every request.
const warnedMissingClientIp = new WeakSet<object>();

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

/** `Retry-After` in whole seconds, never below 1 because capacity opens at `resetSeconds`. */
export const computeRateLimitRetryAfter = (
	resetSeconds: number,
	nowSeconds: number,
): number => Math.max(1, resetSeconds - nowSeconds);

export type RateLimitResult = {
	rateLimit?: {
		limit: number;
		remaining: number;
		reset: number;
		category: string;
	};
};

/** Limits requests per client IP; with no usable IP all callers share one bucket, and calls without `request` pass. */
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
		// A test clock advance delivers callbacks in bursts; a 429 would strand the payments.
		if (isSimulatorRequest(ctx.request)) {
			return {};
		}

		const trustedIp = getTrustedRequestIp(
			ctx.request.headers,
			ctx.context.options,
		);
		const clientId = trustedIp ? toRateLimitClientId(trustedIp) : null;
		// With no trusted header configured, startup already warned about the shared
		// bucket; this catches a configured header the proxy did not send.
		if (
			!clientId &&
			resolveTrustedIpHeaders(ctx.context.options).length > 0 &&
			!warnedMissingClientIp.has(ctx.context.logger)
		) {
			warnedMissingClientIp.add(ctx.context.logger);
			ctx.context.logger.logWarning(
				"A request carried no usable client IP in trustedIpHeaders, so it was rate limited in the bucket shared by every such caller. Check that your proxy sets one of those headers.",
				{
					domain: "runtime",
					action: "rate_limit.client_ip_missing",
					outcome: "degraded",
				},
			);
		}

		const { maxRequests, windowSeconds } = config;
		const { admitted, remaining, reset } = await store.consume(
			clientId ? `${key}:${clientId}` : key,
			maxRequests,
			windowSeconds,
		);
		const resetSeconds = Math.ceil(reset / 1000);

		const headers = {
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
				realClock.now().getTime(),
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
