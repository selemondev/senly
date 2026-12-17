import { ApiError, rateLimitGuidance } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import type { RateLimitBucket } from "@senly/redis";

import {
	computeRateLimitRetryAfter,
	formatRateLimitMessage,
} from "@/core/api/middlewares/rate-limit";
import { isSimulatorRequest } from "@/core/providers/daraja/simulator/deliver";
import { RateLimitStore } from "@/core/redis/store";
import type { SenlyOptions } from "@/core/types/init";
import { getRateLimitClientId } from "@/core/utils/request-ip";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

export const PROMOTION_CODE_ATTEMPT_LIMIT = 10;
export const PROMOTION_CODE_ATTEMPT_WINDOW_SECONDS = 600;
export const PROMOTION_CODE_FAILURE_LIMITS = {
	perClient: 15,
	perPaymentLink: 50,
} as const;

export type PromotionCodeAttempt = { member: string; failureKeys: string[] };

const store = new RateLimitStore();

export const consumePromotionCodeAttempt = async (input: {
	sessionId: string;
	paymentLinkId: string | null;
	request: Request | undefined;
	options: Pick<
		SenlyOptions,
		"rateLimit" | "trustedIpHeaders" | "plugins" | "trustSocketAddress"
	>;
	requestId: string;
	logger: Pick<PublicLogger, "logWarning">;
}): Promise<PromotionCodeAttempt | null> => {
	if (input.options.rateLimit?.enabled === false) return null;

	const windowSeconds = PROMOTION_CODE_ATTEMPT_WINDOW_SECONDS;
	const failureBuckets: RateLimitBucket[] = [];
	if (!input.request || !isSimulatorRequest(input.request)) {
		const clientId = input.request
			? getRateLimitClientId(input.request, input.options)
			: null;
		if (clientId) {
			failureBuckets.push({
				key: `{promotion-code}:ip:${clientId}`,
				maxRequests:
					input.options.rateLimit?.promotionCodeFailures?.perClient ??
					PROMOTION_CODE_FAILURE_LIMITS.perClient,
				windowSeconds,
			});
		}
		if (input.paymentLinkId) {
			failureBuckets.push({
				key: `{promotion-code}:link:${input.paymentLinkId}`,
				maxRequests:
					input.options.rateLimit?.promotionCodeFailures?.perPaymentLink ??
					PROMOTION_CODE_FAILURE_LIMITS.perPaymentLink,
				windowSeconds,
			});
		}
	}
	const buckets: RateLimitBucket[] = [
		{
			key: `{promotion-code}:session:${input.sessionId}`,
			maxRequests: PROMOTION_CODE_ATTEMPT_LIMIT,
			windowSeconds,
		},
		...failureBuckets,
	];

	const consumed = await store.consumeAllUnlessRedisDown(buckets, input.logger);
	if (!consumed) return null;
	const refused = buckets.flatMap((bucket, index) => {
		const result = consumed[index];
		return result && !result.admitted
			? [{ ...bucket, reset: result.reset }]
			: [];
	});
	if (refused.length === 0) {
		const member = consumed[0]?.member;
		return member
			? { member, failureKeys: failureBuckets.map(({ key }) => key) }
			: null;
	}

	const binding = refused.reduce((latest, bucket) =>
		bucket.reset > latest.reset ? bucket : latest,
	);
	const resetSeconds = Math.ceil(binding.reset / 1000);
	const retryAfter = computeRateLimitRetryAfter(
		resetSeconds,
		getCurrentUnixTimestamp(),
	);
	const error = new ApiError(
		formatRateLimitMessage(binding.maxRequests, binding.windowSeconds),
		"RATE_LIMIT_EXCEEDED",
		429,
		{
			limit: binding.maxRequests,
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

export const releasePromotionCodeAttempt = async (
	attempt: PromotionCodeAttempt | null,
	logger: Pick<PublicLogger, "logWarning">,
): Promise<void> => {
	if (!attempt || attempt.failureKeys.length === 0) return;
	await store.releaseUnlessRedisDown(
		attempt.failureKeys,
		attempt.member,
		logger,
	);
};
