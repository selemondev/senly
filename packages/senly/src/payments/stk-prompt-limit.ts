import { createHmac } from "node:crypto";

import { ApiError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";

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

/**
 * Spends one STK prompt from the phone's and then the payment link's hourly budgets.
 * Throws 429 when either is spent and 503 when Redis fails, so no prompt goes out unmetered.
 */
export const consumeStkPromptAllowance = async (
	context: PromptLimitContext,
	{ invoiceId, phoneNumber }: { invoiceId: string; phoneNumber: string },
): Promise<void> => {
	// Keyed with the instance secret: a plain hash of a 254XXXXXXXXX number is reversible.
	const phoneKey = createHmac("sha256", context.secret)
		.update(phoneNumber)
		.digest("hex");
	// Phone first, so a refusal for the phone never spends the link's budget.
	const buckets = [
		{ key: `stk_prompts:phone:${phoneKey}`, ...STK_PROMPT_LIMITS.perPhone },
		{
			key: `stk_prompts:invoice:${invoiceId}`,
			...STK_PROMPT_LIMITS.perPaymentLink,
		},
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
			throw error;
		}
	}
};
