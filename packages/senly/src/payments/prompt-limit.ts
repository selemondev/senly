import { createHmac } from "node:crypto";

import {
	ApiError,
	paymentPromptLimitGuidance,
	SenlyError,
} from "@senly/errors";
import type { PublicLogger } from "@senly/logger";

import { realClock } from "@/core/context/clock";
import { deriveInstanceKey } from "@/core/security/instance-key";
import type { SenlyOptions } from "@/core/types/init";

export const PROMPT_LIMITS = {
	perPaymentLink: { maxPrompts: 5, windowSeconds: 3600 },
	perPhone: { maxPrompts: 3, windowSeconds: 3600 },
} as const;

export const PROMPT_LIMIT_CEILINGS = {
	perPaymentLink: 20,
	perPhone: 10,
	minWindowMinutes: 10,
	maxWindowMinutes: 1440,
} as const;

export const PAYMENT_PROMPT_LIMIT_EXCEEDED = "PAYMENT_PROMPT_LIMIT_EXCEEDED";

type ResolvedPromptLimits = {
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

export const resolvePromptLimits = (
	promptLimits: SenlyOptions["promptLimits"],
): ResolvedPromptLimits => {
	const defaults = PROMPT_LIMITS;
	const perPaymentLink =
		promptLimits?.perPaymentLink ?? defaults.perPaymentLink.maxPrompts;
	const perPhone = promptLimits?.perPhone ?? defaults.perPhone.maxPrompts;
	const windowMinutes =
		promptLimits?.windowMinutes ?? defaults.perPhone.windowSeconds / 60;
	checkCount(
		"perPaymentLink",
		perPaymentLink,
		PROMPT_LIMIT_CEILINGS.perPaymentLink,
		defaults.perPaymentLink.maxPrompts,
	);
	checkCount(
		"perPhone",
		perPhone,
		PROMPT_LIMIT_CEILINGS.perPhone,
		defaults.perPhone.maxPrompts,
	);
	if (
		!Number.isInteger(windowMinutes) ||
		windowMinutes < PROMPT_LIMIT_CEILINGS.minWindowMinutes ||
		windowMinutes > PROMPT_LIMIT_CEILINGS.maxWindowMinutes
	) {
		throw new SenlyError(
			`promptLimits.windowMinutes is ${windowMinutes}. Set it to whole minutes from ${PROMPT_LIMIT_CEILINGS.minWindowMinutes} to ${PROMPT_LIMIT_CEILINGS.maxWindowMinutes}, or remove it to use ${PROMPT_LIMITS.perPhone.windowSeconds / 60}.`,
		);
	}
	const windowSeconds = windowMinutes * 60;
	return {
		perPaymentLink: { maxPrompts: perPaymentLink, windowSeconds },
		perPhone: { maxPrompts: perPhone, windowSeconds },
	};
};

export type PromptLimitContext = {
	options: Pick<SenlyOptions, "redis" | "promptLimits">;
	secret: string;
	logger: PublicLogger;
	requestId?: string;
};

export const consumePromptAllowance = async (
	context: PromptLimitContext,
	{
		paymentLinkId,
		phoneNumber,
		testClockId,
	}: { paymentLinkId: string; phoneNumber: string; testClockId: string | null },
	scope = {
		key: deriveInstanceKey(context.secret, "payer-identifier"),
		prefix: "payment_prompts",
	},
): Promise<void> => {
	if (testClockId) return;
	const phoneKey = createHmac("sha256", scope.key)
		.update(phoneNumber)
		.digest("hex");
	const configured = resolvePromptLimits(context.options.promptLimits);
	const limits = [
		{
			name: "payment link",
			key: `${scope.prefix}:link:${paymentLinkId}`,
			...configured.perPaymentLink,
		},
		{
			name: "phone",
			key: `${scope.prefix}:phone:${phoneKey}`,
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
			"A payment prompt was refused because Redis could not count prompts for the payment link.",
			{
				domain: "payment",
				action: "payment_prompt_limit.redis_failed",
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
		`A payment prompt for ${paymentLinkId} was refused: the prompt limit per ${refused.map(({ name }) => name).join(" and per ")} is used up for ${retryAfter} more seconds.`,
		{
			domain: "payment",
			action: "payment_prompt_limit.excess_rate_limit_exceeded",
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
