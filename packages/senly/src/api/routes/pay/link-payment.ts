import { ApiError } from "@senly/errors";
import { PaymentIntentStatus, toKenyanPhoneNumber } from "@senly/shared";

import {
	commonHeaders,
	rateLimitHeaders,
	retryHeaders,
} from "@/core/api/constant";
import type { SenlyOpenAPIMediaType } from "@/core/api/utils/openapi";
import { errorSchema } from "@/core/api/utils/openapi-responses";
import { PAYMENT_PROMPT_LIMIT_EXCEEDED } from "@/core/payments/stk-prompt-limit";
import type {
	CheckoutSessionLineAmount,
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

export const requirePaymentPhoneNumber = (
	body: { phone_number?: unknown } | undefined,
): string => {
	const rawPhoneNumber =
		typeof body?.phone_number === "string" ? body.phone_number : "";

	if (!rawPhoneNumber.trim()) {
		throw new ApiError(
			"A phone number is required to initiate payment.",
			"PHONE_NUMBER_REQUIRED",
			400,
		);
	}

	const phoneNumber = toKenyanPhoneNumber(rawPhoneNumber);
	if (phoneNumber === null) {
		throw new ApiError(
			"The phone number is not a Kenyan M-PESA number. Send it as 07XXXXXXXX, 01XXXXXXXX or 2547XXXXXXXX.",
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
							"Kenyan M-PESA number in any common shape (07…, 01…, 254…, +254…).",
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
