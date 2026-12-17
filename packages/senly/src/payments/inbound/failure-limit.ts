import { ApiError, callbackRateLimitGuidance } from "@senly/errors";
import { createProviderLog } from "@senly/logger";

import { realClock } from "@/core/context/clock";
import type { SenlyOptions } from "@/core/types/init";
import { toRateLimitClientId } from "@/core/utils/request-ip";

export const INBOUND_FAILURE_LIMIT = {
	maxFailures: 10,
	windowSeconds: 600,
} as const;

export const CALLBACK_RATE_LIMITED = "CALLBACK_RATE_LIMITED";

type LimitOptions = Pick<SenlyOptions, "redis" | "rateLimit">;

export interface InboundSource {
	provider: string;
	source: string;
}

export const inboundSource = (
	provider: string,
	sourceIp: string | null,
): InboundSource => ({
	provider,
	source:
		(sourceIp === null ? null : toRateLimitClientId(sourceIp)) ?? "unknown",
});

const limitKey = (
	kind: "failures" | "blocked",
	{ provider, source }: InboundSource,
) => `inbound_callback_${kind}:${provider}:${source}`;

// STRUCTURAL: a catch clause hands over whatever the Redis client threw.
const logRedisFailure = (provider: string, action: string, error: unknown) => {
	createProviderLog({
		provider: { provider },
		action,
		outcome: "degraded",
		error:
			error instanceof Error
				? { name: error.name, message: error.message }
				: { message: String(error) },
	}).warn("Callback failure limit skipped: Redis call failed");
};

// Trade-off: a Redis error lets the callback through rather than refusing a provider that may be sending a real payment.
export const assertInboundSourceNotBlocked = async (
	options: LimitOptions,
	from: InboundSource,
	requestId: string | null,
): Promise<void> => {
	if (options.rateLimit?.enabled === false) return;
	let blockedUntil: number | null;
	try {
		blockedUntil = await options.redis.get<number>(limitKey("blocked", from));
	} catch (error) {
		logRedisFailure(
			from.provider,
			"callback.failure_limit.check_failed",
			error,
		);
		return;
	}
	if (blockedUntil === null) return;

	const nowMs = realClock.now().getTime();
	const retryAfter = Math.max(
		1,
		Math.ceil((Number(blockedUntil) - nowMs) / 1000),
	);
	const { maxFailures, windowSeconds } = INBOUND_FAILURE_LIMIT;
	const error = new ApiError(
		`Too many rejected callbacks from this source. Maximum ${maxFailures} per ${windowSeconds / 60} minutes.`,
		CALLBACK_RATE_LIMITED,
		429,
		{ retry_after: retryAfter },
		requestId ?? undefined,
		nowMs,
	);
	error.headers = { "Retry-After": retryAfter.toString() };
	error.guidance = callbackRateLimitGuidance(retryAfter);
	throw error;
};

export const recordInboundFailure = async (
	options: LimitOptions,
	from: InboundSource,
): Promise<void> => {
	if (options.rateLimit?.enabled === false) return;
	const { maxFailures, windowSeconds } = INBOUND_FAILURE_LIMIT;
	try {
		const { admitted, remaining, reset } = await options.redis.consume(
			limitKey("failures", from),
			maxFailures,
			windowSeconds,
		);
		if (admitted && remaining > 0) return;
		await options.redis.set(
			limitKey("blocked", from),
			reset,
			Math.max(1000, reset - realClock.now().getTime()),
		);
	} catch (error) {
		logRedisFailure(
			from.provider,
			"callback.failure_limit.record_failed",
			error,
		);
	}
};
