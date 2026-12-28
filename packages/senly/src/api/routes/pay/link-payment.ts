import { ApiError } from "@senly/errors";
import type { ErrorGuidance } from "@senly/errors/types";
import { AuditActor, PaymentIntentStatus } from "@senly/shared";
import { z } from "zod";

import {
	commonHeaders,
	rateLimitHeaders,
	retryHeaders,
} from "@/core/api/constant";
import type { SenlyOpenAPIMediaType } from "@/core/api/utils/openapi";
import { errorSchema } from "@/core/api/utils/openapi-responses";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now } from "@/core/context/clock";
import {
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import {
	isLivePaymentAttempt,
	isUnsentPaymentIntent,
	readAttemptRound,
	type AttemptRoundReader,
} from "@/core/payments/attempts/attempt-rounds";
import { normalizePromptPhone } from "@/core/payments/phone";
import { PAYMENT_PROMPT_LIMIT_EXCEEDED } from "@/core/payments/phone-prompt-limit";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import { hasPromptStatusCheckEnded } from "@/core/payments/prompt-status-check";
import { storedPhone } from "@/core/payments/stored-phone";
import type { Catalog } from "@/core/providers/types";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	CheckoutSessionLineAmount,
	InternalAdapter,
	PaymentContext,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

export type PayRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

export const requirePayQueues = (ctx: PayRouteContext): InternalQueues => {
	const queues = ctx.context.internalQueues;
	if (!queues) {
		throw new ApiError(
			"Payment queues are not configured",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}
	return queues;
};

export const RETRYABLE_PRIOR_INTENT_STATUSES = new Set<string>([
	PaymentIntentStatus.FAILED,
	PaymentIntentStatus.CANCELED,
]);

export const OPEN_PAYMENT_INTENT_STATUSES = new Set<string>([
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.REQUIRES_ACTION,
	PaymentIntentStatus.PROCESSING,
]);

export const isRetryableIntent = async (
	reader: AttemptRoundReader &
		Partial<Pick<InternalAdapter, "findPaymentIntentPayer">>,
	intent: { id: string; status: string },
): Promise<boolean> => {
	if (RETRYABLE_PRIOR_INTENT_STATUSES.has(intent.status)) return true;
	if (intent.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION) return false;
	const round = await readAttemptRound(reader, intent.id);
	if (round.attempts.length === 0) {
		if (!reader.findPaymentIntentPayer) return false;
		const payer = await reader.findPaymentIntentPayer(intent.id);
		return (
			payer !== null && payer.phone_number === null && payer.provider === null
		);
	}
	return !round.attempts.some(isLivePaymentAttempt);
};

export const isPaymentAttemptOpen = async (
	reader: AttemptRoundReader &
		Partial<Pick<InternalAdapter, "findPaymentIntentPayer">>,
	intent: Pick<PaymentIntentResponse, "id" | "status">,
	nowMs: number,
) =>
	!(await isRetryableIntent(reader, intent)) &&
	!(await hasPromptStatusCheckEnded(reader, intent, nowMs));

export const isPromptInFlight = async (
	reader: AttemptRoundReader,
	intent: Pick<PaymentIntentResponse, "id" | "status">,
	nowMs: number,
) =>
	intent.status !== PaymentIntentStatus.SUCCEEDED &&
	(await isPaymentAttemptOpen(reader, intent, nowMs)) &&
	!(await isUnsentPaymentIntent(reader, intent));

export const supersedeEndedPrompt = async (
	ctx: PayRouteContext,
	intent: PaymentIntentResponse,
) => {
	const { adapter, internalAdapter, requestId, version } = ctx.context;
	const { result: canceled } = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockPaymentIntent(intent.id);
				const live = await internalAdapter.findPaymentIntentById(intent.id);
				if (
					!live ||
					!(await hasPromptStatusCheckEnded(
						internalAdapter,
						live,
						now().getTime(),
					))
				) {
					return null;
				}
				return cancelUnsentPaymentIntentInTransaction(
					ctx.context,
					live,
					{
						apiVersion: version,
						requestId,
						audit: {
							actor_type: AuditActor.API,
							metadata: { request_id: requestId ?? null },
						},
					},
					"payment_superseded",
				);
			},
			event: () => null,
		},
	);
	if (canceled) {
		await runCanceledInvoicePaymentIntentEffects(
			ctx.context,
			[canceled],
			"payment_superseded",
		);
	}
};

/** Throws 409 `PAYMENT_IN_PROGRESS` when `intent`'s prompt is still open on a phone other than `phoneNumber`. */
export const refusePromptOnOtherPhone = async (
	reader: AttemptRoundReader & Pick<InternalAdapter, "findPaymentIntentPayer">,
	intent: { id: string; status: string },
	phoneNumber: string,
	payable: { noun: string; guidance: ErrorGuidance },
) => {
	if (
		intent.status === PaymentIntentStatus.SUCCEEDED ||
		(await isRetryableIntent(reader, intent))
	) {
		return;
	}
	const round = await readAttemptRound(reader, intent.id);
	const activeAttempt =
		round.latest ?? round.attempts.find(isLivePaymentAttempt) ?? null;
	if (
		activeAttempt?.flow === "PAYER_TRANSFER" &&
		isLivePaymentAttempt(activeAttempt)
	) {
		throw new ApiError(
			`This ${payable.noun} already has a payment attempt in progress.`,
			"PAYMENT_INTENT_ALREADY_PROCESSING",
			409,
		);
	}
	const storedPhone = (await reader.findPaymentIntentPayer(intent.id))
		?.phone_number;
	refuseOtherPromptPhone(storedPhone, phoneNumber, payable);
};

export const refuseOtherPromptPhone = (
	storedNumber: string | null | undefined,
	phoneNumber: string,
	payable: { noun: string; guidance: ErrorGuidance },
) => {
	if (
		!storedNumber ||
		(storedPhone(storedNumber) ?? storedNumber) ===
			(storedPhone(phoneNumber) ?? phoneNumber)
	) {
		return;
	}
	const phone = maskPhoneNumber(storedNumber);
	const error = new ApiError(
		`A payment prompt for this ${payable.noun} is already waiting on another phone (${phone}).`,
		"PAYMENT_IN_PROGRESS",
		409,
		{ phone },
	);
	error.guidance = payable.guidance;
	throw error;
};

export const requirePaymentPhoneNumber = (
	body: { phone_number?: unknown } | undefined,
	currency?: string,
	catalog?: Catalog,
	testClockId?: string | null,
): string => {
	const parsedPhoneNumber = z.string().safeParse(body?.phone_number);
	const rawPhoneNumber = parsedPhoneNumber.success
		? parsedPhoneNumber.data
		: "";

	if (!rawPhoneNumber.trim()) {
		throw new ApiError(
			"A phone number is required to initiate payment.",
			"PHONE_NUMBER_REQUIRED",
			400,
		);
	}

	const phoneNumber = normalizePromptPhone(
		rawPhoneNumber,
		currency,
		catalog,
		testClockId,
	);
	if (phoneNumber === null) {
		throw new ApiError(
			"Enter a mobile number supported by the payment provider, including its country code.",
			"INVALID_PHONE_NUMBER",
			400,
		);
	}
	return phoneNumber;
};

export const checkoutPaymentDescription = (
	sessionId: string,
	lines: readonly Pick<CheckoutSessionLineAmount, "description">[],
): string => {
	const names = lines.flatMap((line) => {
		const name = line.description.trim();
		return name ? [name] : [];
	});
	const [first] = names;
	if (first === undefined) return `Checkout session ${sessionId}`;
	const others = names.length - 1;
	if (others === 0) return first;
	return `${first} and ${others} more ${others === 1 ? "item" : "items"}`;
};

export const paymentPhoneNumberRequestBody = {
	content: {
		"application/json": {
			schema: {
				type: "object",
				properties: {
					phone_number: {
						type: "string",
						description:
							"Mobile number with its country code, or a local number the payment provider accepts.",
					},
				},
				required: ["phone_number"],
			},
		},
	},
} satisfies { content: { "application/json": SenlyOpenAPIMediaType } };

export const paymentPromptLimitResponse = {
	description: "Rate limit or payment prompt limit exceeded",
	headers: { ...commonHeaders, ...rateLimitHeaders, ...retryHeaders },
	content: {
		"application/json": {
			schema: errorSchema("rate_limit_error", [
				"RATE_LIMIT_EXCEEDED",
				PAYMENT_PROMPT_LIMIT_EXCEEDED,
			]),
		},
	},
};
