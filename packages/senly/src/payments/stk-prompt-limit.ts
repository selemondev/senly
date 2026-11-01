import { createHmac } from "node:crypto";

import { ApiError, paymentPromptLimitGuidance } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { toKenyanPhoneNumber } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { SenlyOptions } from "@/core/types/init";

export const STK_PROMPT_LIMITS = {
	perPaymentLink: { maxPrompts: 5, windowSeconds: 3600 },
	perPhone: { maxPrompts: 3, windowSeconds: 3600 },
} as const;

export const PAYMENT_PROMPT_LIMIT_EXCEEDED = "PAYMENT_PROMPT_LIMIT_EXCEEDED";

type PromptLimitContext = {
	options: Pick<SenlyOptions, "redis">;
	secret: string;
	logger: PublicLogger;
	requestId?: string;
};

// Fails closed: a Redis error throws 503, so no prompt goes out unmetered.
export const consumeStkPromptAllowance = async (
	context: PromptLimitContext,
	{
		paymentLinkId,
		phoneNumber,
	}: { paymentLinkId: string; phoneNumber: string },
): Promise<void> => {
	const phoneKey = createHmac("sha256", context.secret)
		.update(toKenyanPhoneNumber(phoneNumber) ?? phoneNumber)
		.digest("hex");
	const buckets = [
		{
			key: `stk_prompts:link:${paymentLinkId}`,
			...STK_PROMPT_LIMITS.perPaymentLink,
		},
		{ key: `stk_prompts:phone:${phoneKey}`, ...STK_PROMPT_LIMITS.perPhone },
	];

	for (const { key, maxPrompts, windowSeconds } of buckets) {
		const outcome = await context.options.redis
			.consume(key, maxPrompts, windowSeconds)
			.catch((error: unknown) => {
				context.logger.logWarning(
					"An M-PESA prompt was refused because Redis could not count prompts for the payment link.",
					{
						domain: "payment",
						action: "stk_prompt_limit.redis_failed",
						outcome: "failed",
						error: {
							message: error instanceof Error ? error.message : String(error),
						},
					},
				);
				throw new ApiError(
					"Payments are unavailable right now. Try again in a few minutes.",
					"SERVICE_UNAVAILABLE",
					503,
					undefined,
					context.requestId,
				);
			});

		if (!outcome.admitted) {
			const now = realClock.now().getTime();
			const retryAfter = Math.max(1, Math.ceil((outcome.reset - now) / 1000));
			const minutes = Math.ceil(retryAfter / 60);
			const error = new ApiError(
				`Too many payment requests for now. Try again in ${minutes === 1 ? "1 minute" : `${minutes} minutes`}.`,
				PAYMENT_PROMPT_LIMIT_EXCEEDED,
				429,
				{ retry_after: retryAfter },
				context.requestId,
				now,
			);
			error.headers = { "Retry-After": retryAfter.toString() };
			error.guidance = paymentPromptLimitGuidance(retryAfter);
			throw error;
		}
	}
};
