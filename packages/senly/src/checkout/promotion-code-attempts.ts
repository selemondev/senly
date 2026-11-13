import { ApiError, rateLimitGuidance } from "@senly/errors";

import {
	computeRateLimitRetryAfter,
	formatRateLimitMessage,
} from "@/core/api/middlewares/rate-limit";
import { RateLimitStore } from "@/core/redis/store";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

export const PROMOTION_CODE_ATTEMPT_LIMIT = 10;
export const PROMOTION_CODE_ATTEMPT_WINDOW_SECONDS = 600;

const store = new RateLimitStore();

export const consumePromotionCodeAttempt = async (input: {
	sessionId: string;
	enabled: boolean;
	requestId: string;
}): Promise<void> => {
	if (!input.enabled) return;

	const { admitted, reset } = await store.consume(
		`promotion-code:${input.sessionId}`,
		PROMOTION_CODE_ATTEMPT_LIMIT,
		PROMOTION_CODE_ATTEMPT_WINDOW_SECONDS,
	);
	if (admitted) return;

	const resetSeconds = Math.ceil(reset / 1000);
	const retryAfter = computeRateLimitRetryAfter(
		resetSeconds,
		getCurrentUnixTimestamp(),
	);
	const error = new ApiError(
		formatRateLimitMessage(
			PROMOTION_CODE_ATTEMPT_LIMIT,
			PROMOTION_CODE_ATTEMPT_WINDOW_SECONDS,
		),
		"RATE_LIMIT_EXCEEDED",
		429,
		{
			limit: PROMOTION_CODE_ATTEMPT_LIMIT,
			remaining: 0,
			reset: resetSeconds,
			retry_after: retryAfter,
			category: "promotion_code",
		},
		input.requestId,
	);
	error.headers = { "Retry-After": retryAfter.toString() };
	error.guidance = rateLimitGuidance(retryAfter);
	throw error;
};
