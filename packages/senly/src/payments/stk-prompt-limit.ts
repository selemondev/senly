import { createHmac } from "node:crypto";

import {
	ApiError,
	paymentPromptLimitGuidance,
	SenlyError,
} from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { toKenyanPhoneNumber } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import { deriveInstanceKey } from "@/core/security/instance-key";
import type { SenlyOptions } from "@/core/types/init";

export const STK_PROMPT_LIMITS = {
	perPaymentLink: { maxPrompts: 5, windowSeconds: 3600 },
	perPhone: { maxPrompts: 3, windowSeconds: 3600 },
} as const;

export const STK_PROMPT_LIMIT_CEILINGS = {
	perPaymentLink: 20,
	perPhone: 10,
	minWindowMinutes: 10,
	maxWindowMinutes: 1440,
} as const;

export const PAYMENT_PROMPT_LIMIT_EXCEEDED = "PAYMENT_PROMPT_LIMIT_EXCEEDED";

type ResolvedStkPromptLimits = {
	perPaymentLink: { maxPrompts: number; windowSeconds: number };
	perPhone: { maxPrompts: number; windowSeconds: number };
};

const checkCount = (
	name: string,
	value: number,
	ceiling: number,
	fallback: number,
): void => {
	if (!Number.isInteger(value) || value < 1 || value > ceiling) {
		throw new SenlyError(
			`promptLimits.${name} is ${value}. Set it to a whole number from 1 to ${ceiling}, or remove it to use ${fallback}.`,
		);
	}
};

export const resolveStkPromptLimits = (
	promptLimits: SenlyOptions["promptLimits"],
): ResolvedStkPromptLimits => {
	const defaults = STK_PROMPT_LIMITS;
	const perPaymentLink =
		promptLimits?.perPaymentLink ?? defaults.perPaymentLink.maxPrompts;
	const perPhone = promptLimits?.perPhone ?? defaults.perPhone.maxPrompts;
	const windowMinutes =
		promptLimits?.windowMinutes ?? defaults.perPhone.windowSeconds / 60;
	checkCount(
		"perPaymentLink",
		perPaymentLink,
		STK_PROMPT_LIMIT_CEILINGS.perPaymentLink,
		defaults.perPaymentLink.maxPrompts,
	);
	checkCount(
		"perPhone",
		perPhone,
		STK_PROMPT_LIMIT_CEILINGS.perPhone,
		defaults.perPhone.maxPrompts,
	);
	if (
		!Number.isInteger(windowMinutes) ||
		windowMinutes < STK_PROMPT_LIMIT_CEILINGS.minWindowMinutes ||
		windowMinutes > STK_PROMPT_LIMIT_CEILINGS.maxWindowMinutes
	) {
		throw new SenlyError(
			`promptLimits.windowMinutes is ${windowMinutes}. Set it to whole minutes from ${STK_PROMPT_LIMIT_CEILINGS.minWindowMinutes} to ${STK_PROMPT_LIMIT_CEILINGS.maxWindowMinutes}, or remove it to use ${STK_PROMPT_LIMITS.perPhone.windowSeconds / 60}.`,
		);
	}
	const windowSeconds = windowMinutes * 60;
	return {
		perPaymentLink: { maxPrompts: perPaymentLink, windowSeconds },
		perPhone: { maxPrompts: perPhone, windowSeconds },
	};
};

type PromptLimitContext = {
	options: Pick<SenlyOptions, "redis" | "promptLimits">;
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
	const phoneKey = createHmac(
		"sha256",
		deriveInstanceKey(context.secret, "stk-prompt-limit"),
	)
		.update(toKenyanPhoneNumber(phoneNumber) ?? phoneNumber)
		.digest("hex");
	const configured = resolveStkPromptLimits(context.options.promptLimits);
	const limits = [
		{
			name: "payment link",
			key: `stk_prompts:link:${paymentLinkId}`,
			...configured.perPaymentLink,
		},
		{
			name: "phone",
			key: `stk_prompts:phone:${phoneKey}`,
			...configured.perPhone,
		},
	];
	let outcomes: Awaited<ReturnType<typeof context.options.redis.consumeAll>>;
	try {
		outcomes = await context.options.redis.consumeAll(
			limits.map(({ key, maxPrompts, windowSeconds }) => ({
				key,
				maxRequests: maxPrompts,
				windowSeconds,
			})),
		);
	} catch (error) {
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
	}

	const refused = limits.flatMap((limit, index) => {
		const outcome = outcomes[index];
		return outcome && !outcome.admitted
			? [{ ...limit, reset: outcome.reset }]
			: [];
	});
	if (refused.length === 0) return;

	const now = realClock.now().getTime();
	const reset = Math.max(...refused.map((outcome) => outcome.reset));
	const retryAfter = Math.max(1, Math.ceil((reset - now) / 1000));
	const minutes = Math.ceil(retryAfter / 60);
	context.logger.logWarning(
		`An M-PESA prompt for ${paymentLinkId} was refused: the prompt limit per ${refused.map(({ name }) => name).join(" and per ")} is used up for ${retryAfter} more seconds.`,
		{
			domain: "payment",
			action: "stk_prompt_limit.excess_rate_limit_exceeded",
			outcome: "failed",
			request: { requestId: context.requestId ?? null },
			details: {
				payment_link_id: paymentLinkId,
				phone_hash: phoneKey,
				limits: refused.map(({ name, maxPrompts, windowSeconds }) => ({
					limit: name,
					max_prompts: maxPrompts,
					window_seconds: windowSeconds,
				})),
				retry_after: retryAfter,
			},
		},
	);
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
