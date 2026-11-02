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
// Clocked payments go to the simulator, never to a real phone, so they skip both limits.
export const consumeStkPromptAllowance = async (
	context: PromptLimitContext,
	{
		paymentLinkId,
		phoneNumber,
		testClockId,
	}: { paymentLinkId: string; phoneNumber: string; testClockId: string | null },
): Promise<void> => {
	if (testClockId) return;
	const phoneKey = createHmac("sha256", context.secret)
		.update(toKenyanPhoneNumber(phoneNumber) ?? phoneNumber)
		.digest("hex");
	const outcomes = await context.options.redis
		.consumeAll([
			{
				key: `stk_prompts:link:${paymentLinkId}`,
				maxRequests: STK_PROMPT_LIMITS.perPaymentLink.maxPrompts,
				windowSeconds: STK_PROMPT_LIMITS.perPaymentLink.windowSeconds,
			},
			{
				key: `stk_prompts:phone:${phoneKey}`,
				maxRequests: STK_PROMPT_LIMITS.perPhone.maxPrompts,
				windowSeconds: STK_PROMPT_LIMITS.perPhone.windowSeconds,
			},
		])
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

	const refused = outcomes.filter((outcome) => !outcome.admitted);
	if (refused.length === 0) return;

	const now = realClock.now().getTime();
	const reset = Math.max(...refused.map((outcome) => outcome.reset));
	const retryAfter = Math.max(1, Math.ceil((reset - now) / 1000));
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
};
