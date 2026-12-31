import {
	type PaymentErrorDefinition,
	type ProviderErrors,
	ProviderUnavailableError,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";
import * as z from "zod";

export type StablecoinErrorCode = "transaction_reverted";

export const STABLECOIN_ERROR_DEFINITIONS = {
	transaction_reverted: {
		code: "transaction_reverted",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The {network} transfer reverted on-chain and moved no funds.",
		action: "Show the customer message and let the buyer start a new transfer.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction:
				"Confirm a new attempt with POST /payment_intents/:id/confirm once the buyer is ready to send again.",
		},
		customerMessage:
			"The transfer failed on {network} and no funds moved. Try sending the payment again.",
		url: "https://senly.dev/docs/errors/transaction-reverted",
	},
} as const satisfies {
	readonly [K in StablecoinErrorCode]: PaymentErrorDefinition<K>;
};

const COLLECT_CODES = new Map<string, StablecoinErrorCode>([
	["reverted", "transaction_reverted"],
	["transaction_reverted", "transaction_reverted"],
]);

const NO_SEND_PORT_CODES = new Map<string, StablecoinErrorCode>();

export const STABLECOIN_PROVIDER_ERRORS: ProviderErrors<StablecoinErrorCode> = {
	codes: {
		collect: COLLECT_CODES,
		refund: NO_SEND_PORT_CODES,
		payout: NO_SEND_PORT_CODES,
		balance: NO_SEND_PORT_CODES,
	},
	fallback: "unknown_error",
	definitions: STABLECOIN_ERROR_DEFINITIONS,
	wording: {
		transaction_expired: {
			message:
				"The transfer window on {network} expired before Senly matched a payment.",
			action: "Check for late transfers before offering a new payment.",
			customerMessage:
				"The payment window expired. If you sent funds, contact the seller before trying again.",
			agentInstruction:
				"Check for an existing transfer before offering another payment.",
		},
		invalid_amount: {
			message:
				"Senly held a transfer on {network} that did not settle the requested amount.",
			action: "Reconcile the held transfer before requesting another payment.",
			customerMessage:
				"Contact the seller to check your transfer before sending more funds.",
			agentInstruction:
				"Refer the held transfer to an operator before collecting any further payment.",
		},
	},
};

export interface ClassifiedTransportError {
	readonly rateLimited: boolean;
	readonly retryAfterMs: number | null;
}

const RATE_LIMIT_RPC_CODES = new Set([-32005, -32016, -32097, 429]);
const RATE_LIMIT_TEXT =
	/rate.?limit|too many requests|\b429\b|compute units per second/i;

const headerDictionarySchema = z.record(z.string(), z.unknown());
const responseWithHeadersSchema = z.looseObject({
	headers: z.unknown().optional(),
});
const transportErrorSchema = z.looseObject({
	status: z.number().optional(),
	statusCode: z.number().optional(),
	code: z.number().optional(),
	headers: z.unknown().optional(),
	response: responseWithHeadersSchema.optional(),
	message: z.string().optional(),
	details: z.string().optional(),
	cause: z.unknown().optional(),
});
const stringSchema = z.string();

const readHeaderValue = (cause: unknown, name: string): string | null => {
	if (cause instanceof Headers) {
		return cause.get(name);
	}
	const parsed = headerDictionarySchema.safeParse(cause);
	if (!parsed.success) return null;
	const target = name.toLowerCase();
	for (const [key, value] of Object.entries(parsed.data)) {
		if (key.toLowerCase() === target) {
			const text = stringSchema.safeParse(value);
			if (text.success) return text.data;
		}
	}
	return null;
};

export const parseRetryAfterMs = (
	value: string | null,
	nowMs: number,
): number | null => {
	if (value === null) return null;
	const trimmed = value.trim();
	if (trimmed === "") return null;
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number(trimmed);
		return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
	}
	const parsedDate = Date.parse(trimmed);
	if (!Number.isNaN(parsedDate)) {
		return Math.max(0, parsedDate - nowMs);
	}
	return null;
};

const inspectErrorChain = (
	cause: unknown,
	nowMs: number,
): ClassifiedTransportError => {
	let current: unknown = cause;
	const seen = new Set<unknown>();
	let rateLimited = false;
	let retryAfterMs: number | null = null;

	while (current !== null && current !== undefined && !seen.has(current)) {
		seen.add(current);
		if (current instanceof ProviderUnavailableError) {
			if (current.retryAfterMs !== null) {
				rateLimited = true;
				retryAfterMs = current.retryAfterMs;
			}
			break;
		}
		const parsedText = stringSchema.safeParse(current);
		if (parsedText.success) {
			if (RATE_LIMIT_TEXT.test(parsedText.data)) {
				rateLimited = true;
			}
			break;
		}
		const parsedRecord = transportErrorSchema.safeParse(current);
		if (parsedRecord.success) {
			const record = parsedRecord.data;
			if (record.status === 429 || record.statusCode === 429) {
				rateLimited = true;
			}
			if (record.code !== undefined && RATE_LIMIT_RPC_CODES.has(record.code)) {
				rateLimited = true;
			}
			const headerValue =
				readHeaderValue(record.headers, "retry-after") ??
				readHeaderValue(record.response?.headers, "retry-after");
			const parsedDelay = parseRetryAfterMs(headerValue, nowMs);
			if (parsedDelay !== null) {
				rateLimited = true;
				retryAfterMs ??= parsedDelay;
			}
			if (
				record.message !== undefined &&
				RATE_LIMIT_TEXT.test(record.message)
			) {
				rateLimited = true;
			}
			if (
				record.details !== undefined &&
				RATE_LIMIT_TEXT.test(record.details)
			) {
				rateLimited = true;
			}
			current = record.cause;
			continue;
		}
		break;
	}
	return { rateLimited, retryAfterMs };
};

export const classifyTransportError = (
	cause: unknown,
	nowMs: number,
): ClassifiedTransportError => inspectErrorChain(cause, nowMs);

export function sourceUnavailable(cause: unknown, source: number) {
	const { rateLimited, retryAfterMs } = classifyTransportError(
		cause,
		Date.now(),
	);
	return new ProviderUnavailableError({
		source,
		...(rateLimited && { retryAfterMs: retryAfterMs ?? 0 }),
	});
}
