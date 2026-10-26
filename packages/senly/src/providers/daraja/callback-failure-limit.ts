import { ApiError } from "@senly/errors";
import { createProviderLog } from "@senly/logger";
import { PaymentProviders } from "@senly/shared";
import * as z from "zod";

import { getErrorMeta } from "@/core/api/utils/event-schema";
import { realClock } from "@/core/context/clock";
import { isSimulatorRequest } from "@/core/providers/daraja/simulator/deliver";
import { isAllowedDarajaCallbackIp } from "@/core/providers/daraja/utils";
import type { SenlyOptions } from "@/core/types/init";
import { toRateLimitClientId } from "@/core/utils/request-ip";

export const DARAJA_CALLBACK_FAILURE_LIMIT = {
	maxFailures: 10,
	windowSeconds: 600,
} as const;

export const DARAJA_CALLBACK_RATE_LIMITED = "DARAJA_CALLBACK_RATE_LIMITED";

type FailureLimitContext = {
	options: Pick<SenlyOptions, "redis" | "rateLimit">;
	requestId?: string | null;
};

/** Null when the source is exempt: no request, a simulator delivery, a Safaricom allowlisted IP, or rate limiting disabled. */
const resolveSource = (
	context: FailureLimitContext,
	request: Request | undefined,
	clientIp: string | null,
): string | null => {
	if (!request || isSimulatorRequest(request)) return null;
	if (context.options.rateLimit?.enabled === false) return null;
	if (!clientIp) return "unknown";
	if (isAllowedDarajaCallbackIp(clientIp)) return null;
	return toRateLimitClientId(clientIp) ?? "unknown";
};

const logRedisFailure = (action: string, error: unknown) => {
	createProviderLog({
		provider: { provider: PaymentProviders.DARAJA },
		action,
		outcome: "degraded",
		error: getErrorMeta(error),
	}).warn("Daraja callback failure limit skipped: Redis call failed");
};

/** Throws 429 when the source exhausted its failure budget; a Redis error lets the callback through. */
export const assertDarajaCallbackSourceNotBlocked = async (
	context: FailureLimitContext,
	request: Request | undefined,
	clientIp: string | null,
): Promise<void> => {
	const source = resolveSource(context, request, clientIp);
	if (!source) return;

	let blockedUntil: number | null;
	try {
		blockedUntil = await context.options.redis.get<number>(
			`daraja_callback_blocked:${source}`,
		);
	} catch (error) {
		logRedisFailure("callback.failure_limit.check_failed", error);
		return;
	}
	if (blockedUntil === null) return;

	const nowMs = realClock.now().getTime();
	const retryAfter = Math.max(
		1,
		Math.ceil((Number(blockedUntil) - nowMs) / 1000),
	);
	const { maxFailures, windowSeconds } = DARAJA_CALLBACK_FAILURE_LIMIT;
	const error = new ApiError(
		`Too many rejected Daraja callbacks from this source. Maximum ${maxFailures} per ${windowSeconds / 60} minutes.`,
		DARAJA_CALLBACK_RATE_LIMITED,
		429,
		{ retry_after: retryAfter },
		context.requestId ?? undefined,
		nowMs,
	);
	error.headers = { "Retry-After": retryAfter.toString() };
	throw error;
};

/** Counts one rejected callback; past the budget the source is blocked until the window frees a slot. */
export const recordDarajaCallbackFailure = async (
	context: FailureLimitContext,
	request: Request | undefined,
	clientIp: string | null,
): Promise<void> => {
	const source = resolveSource(context, request, clientIp);
	if (!source) return;

	const { maxFailures, windowSeconds } = DARAJA_CALLBACK_FAILURE_LIMIT;
	try {
		const { admitted, reset } = await context.options.redis.consume(
			`daraja_callback_failures:${source}`,
			maxFailures,
			windowSeconds,
		);
		if (admitted) return;
		await context.options.redis.set(
			`daraja_callback_blocked:${source}`,
			reset,
			Math.max(1000, reset - realClock.now().getTime()),
		);
	} catch (error) {
		logRedisFailure("callback.failure_limit.record_failed", error);
	}
};

/** A callback the route refused as forged or malformed: any 4xx except the limiter's own 429, or a payload parse error. */
export const isRejectedDarajaCallback = (error: unknown): boolean => {
	if (error instanceof z.ZodError) return true;
	if (!(error instanceof ApiError)) return false;
	const status = Number(error.statusCode);
	return (
		status >= 400 &&
		status < 500 &&
		error.errorCode !== DARAJA_CALLBACK_RATE_LIMITED
	);
};
