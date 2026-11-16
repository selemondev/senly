import { ApiError, rateLimitGuidance } from "@senly/errors";
import { isDevelopment } from "@senly/std-env";

import { realClock } from "@/core/context/clock";
import { isSimulatorRequest } from "@/core/providers/daraja/simulator/deliver";
import type { RateLimitStore } from "@/core/redis/store";
import type { RateLimitOptions } from "@/core/types/init";
import type { RateLimitCategory, RateLimitConfig } from "@/core/types/redis";
import {
	getTrustedRequestIp,
	getTrustedSocketAddress,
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
	validate: { maxRequests: 1000, windowSeconds: 60 },
} as const;

export const RATE_LIMIT_CATEGORIES: ReadonlySet<string> = new Set(
	Object.keys(DEFAULT_LIMITS),
);

// Fetch handlers get no socket address, so development skips this warning rather than telling loopback callers apart.
let warnedMissingClientIp = false;

let warnedRedisUnavailable = false;

export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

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
		if (isSimulatorRequest(ctx.request)) {
			return {};
		}

		const trustedIp = getTrustedRequestIp(
			ctx.request.headers,
			ctx.context.options,
		);
		const socketAddress = getTrustedSocketAddress(
			ctx.request,
			ctx.context.options,
		);
		const clientId =
			(trustedIp ? toRateLimitClientId(trustedIp) : null) ??
			(socketAddress ? toRateLimitClientId(socketAddress) : null);
		if (
			!clientId &&
			!warnedMissingClientIp &&
			!isDevelopment() &&
			(resolveTrustedIpHeaders(ctx.context.options).length > 0 ||
				ctx.context.options.trustSocketAddress === true)
		) {
			warnedMissingClientIp = true;
			ctx.context.logger.logWarning(
				"A request carried no usable client IP in trustedIpHeaders or the connection's remote address, so it was rate limited in the bucket shared by every such caller. Check that the proxy sets one of those headers, or that the server passes its connection to billing.handler.",
				{
					domain: "runtime",
					action: "rate_limit.client_ip_missing",
					outcome: "degraded",
				},
			);
		}

		const { maxRequests, windowSeconds } = config;
		const timeLimit = Promise.withResolvers<string>();
		const timer = setTimeout(
			() =>
				timeLimit.resolve(
					`Redis did not answer within ${RATE_LIMIT_REDIS_TIMEOUT_MS} ms.`,
				),
			RATE_LIMIT_REDIS_TIMEOUT_MS,
		);
		const consumed = await Promise.race([
			store.consume(
				clientId ? `${key}:${clientId}` : key,
				maxRequests,
				windowSeconds,
			),
			timeLimit.promise,
		])
			.catch((error: unknown) =>
				error instanceof Error ? error.message : String(error),
			)
			.finally(() => clearTimeout(timer));
		if (typeof consumed === "string") {
			if (!warnedRedisUnavailable) {
				warnedRedisUnavailable = true;
				ctx.context.logger.logWarning(
					"Requests pass without rate limits until Redis answers the rate limiter again.",
					{
						domain: "runtime",
						action: "rate_limit.redis_unavailable",
						outcome: "degraded",
						error: { message: consumed },
					},
				);
			}
			return {};
		}
		warnedRedisUnavailable = false;
		const { admitted, remaining, reset } = consumed;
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
			error.headers = { ...headers, "Retry-After": retryAfter.toString() };
			error.guidance = rateLimitGuidance(retryAfter);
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
