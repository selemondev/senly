import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import * as z from "zod";

const SEPARATOR = ".";

export const CALLBACK_TOKEN_TTL_SECONDS = 24 * 60 * 60;

const sign = (payload: string, secret: string): string =>
	createHmac("sha256", secret).update(payload).digest("hex");

const toUnixSeconds = (at: Date): number => Math.floor(at.getTime() / 1000);

export const signCallbackToken = (
	intentId: string,
	secret: string,
	now: Date,
): string => {
	const payload = `${intentId}${SEPARATOR}${toUnixSeconds(now) + CALLBACK_TOKEN_TTL_SECONDS}`;
	return `${payload}${SEPARATOR}${sign(payload, secret)}`;
};

export const verifyCallbackToken = (
	token: string | undefined | null,
	secret: string,
	now: Date,
): string | null => {
	if (!token || !secret) return null;
	const signatureIndex = token.lastIndexOf(SEPARATOR);
	if (signatureIndex <= 0) return null;
	const payload = token.slice(0, signatureIndex);
	const provided = token.slice(signatureIndex + 1);

	const expiryIndex = payload.lastIndexOf(SEPARATOR);
	if (expiryIndex <= 0) return null;
	const intentId = payload.slice(0, expiryIndex);
	const expiresAt = payload.slice(expiryIndex + 1);
	if (!/^\d+$/.test(expiresAt)) return null;

	const expected = sign(payload, secret);
	if (
		!/^[a-f0-9]{64}$/.test(provided) ||
		!timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
	)
		return null;
	return Number(expiresAt) > toUnixSeconds(now) ? intentId : null;
};

const stkCallbackBodySchema = z.object({
	Body: z.object({
		stkCallback: z.record(z.string(), z.json().optional()),
	}),
});

export type StkCallbackBody = {
	Body: { stkCallback: Record<string, z.JSONType | undefined> };
};

export const isStkCallbackBody = (body: unknown): body is StkCallbackBody =>
	stkCallbackBodySchema.safeParse(body).success;

export const extractStkCheckoutRequestId = (body: unknown): string | null => {
	const parsed = stkCallbackBodySchema.safeParse(body);
	if (!parsed.success) return null;
	const checkoutRequestId = z
		.string()
		.min(1)
		.safeParse(parsed.data.Body.stkCallback.CheckoutRequestID);
	return checkoutRequestId.success ? checkoutRequestId.data : null;
};

// STRUCTURAL: runs on the raw body of a route shared with result types that must pass through untouched.
export const checkStkCallbackToken = (
	body: unknown,
	token: string | undefined | null,
	secret: string,
	expectedIntentId: string | null | undefined,
	now: Date,
): "missing_or_invalid_token" | "intent_mismatch" | null => {
	if (!secret) return null;
	if (!isStkCallbackBody(body)) return null;
	const attestedIntentId = verifyCallbackToken(token, secret, now);
	if (!attestedIntentId) return "missing_or_invalid_token";
	if (!expectedIntentId || attestedIntentId !== expectedIntentId) {
		return "intent_mismatch";
	}
	return null;
};

export const CallbackType = {
	STK: "stk",
	TRANSACTION_STATUS: "transaction_status",
	TRANSACTION_STATUS_TIMEOUT: "transaction_status_timeout",
	REVERSAL: "reversal",
	B2C_RESULT: "b2c_result",
	ACCOUNT_BALANCE_RESULT: "account_balance_result",
	C2B_VALIDATION: "c2b_validation",
	C2B_CONFIRMATION: "c2b_confirmation",
	PULL: "pull",
	UNKNOWN: "unknown",
} as const;

export type CallbackType = (typeof CallbackType)[keyof typeof CallbackType];

export const SOURCE_IP_HELP_URL =
	"https://senly.dev/docs/mpesa-callbacks#proxy-only-access";

export const PAYMENT_INTENT_CALLBACK_PATH = "payment_intents/callback";
export const C2B_CONFIRMATION_PATH = "providers/daraja/c2b/confirmation";
export const C2B_VALIDATION_PATH = "providers/daraja/c2b/validation";

export const CALLBACK_PATHS = [
	PAYMENT_INTENT_CALLBACK_PATH,
	C2B_CONFIRMATION_PATH,
	C2B_VALIDATION_PATH,
] as const;

export const resolveCallbackUrl = (
	path: string,
	baseUrl?: string,
	explicitUrl?: string,
) => {
	if (explicitUrl) {
		return explicitUrl;
	}

	if (baseUrl) {
		return new URL(
			path,
			baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`,
		).toString();
	}

	throw new Error(
		`Unable to resolve Daraja callback URL for '${path}'. Set baseURL in createSenly, the explicit URL, or SENLY_URL.`,
	);
};

export const resolveC2BUrls = (
	baseUrl?: string,
	input?: {
		confirmation_url?: string;
		validation_url?: string;
	},
) => {
	return {
		confirmation_url: resolveCallbackUrl(
			C2B_CONFIRMATION_PATH,
			baseUrl,
			input?.confirmation_url,
		),
		validation_url: resolveCallbackUrl(
			C2B_VALIDATION_PATH,
			baseUrl,
			input?.validation_url,
		),
	};
};

export const resolveTransactionStatusUrls = (
	baseUrl?: string,
	input?: {
		result_url?: string;
		timeout_url?: string;
	},
) => {
	return {
		result_url: resolveCallbackUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.result_url,
		),
		timeout_url: resolveCallbackUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.timeout_url,
		),
	};
};

export const resolveReversalUrls = resolveTransactionStatusUrls;

export const CALLBACK_IPS: ReadonlySet<string> = new Set([
	"196.201.214.200",
	"196.201.214.206",
	"196.201.213.114",
	"196.201.214.207",
	"196.201.214.208",
	"196.201.213.44",
	"196.201.212.127",
	"196.201.212.138",
	"196.201.212.129",
	"196.201.212.136",
	"196.201.212.74",
	"196.201.212.69",
]);

const MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

const unmapIPv4 = (ip: string): string => {
	const dotted = MAPPED_DOTTED.exec(ip);
	if (dotted) return dotted[1]!;
	const hex = MAPPED_HEX.exec(ip);
	if (!hex) return ip;
	const high = Number.parseInt(hex[1]!, 16);
	const low = Number.parseInt(hex[2]!, 16);
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
};

export const isAllowedCallbackIp = (
	ip: string,
	extraIps: readonly string[] = [],
): boolean => {
	const address = unmapIPv4(ip.trim());
	return CALLBACK_IPS.has(address) || extraIps.includes(address);
};

export function createRelayPolicy(additionalSourceIps: readonly string[]) {
	return {
		delivery: "queue" as const,
		allowedIps: [...new Set([...CALLBACK_IPS, ...additionalSourceIps])],
		responseBody: JSON.stringify({ ResultCode: 0, ResultDesc: "Accepted" }),
		label: "Daraja",
	};
}

export const RECEIPT_NUMBER_PATTERN = /^[A-Z0-9]{10}$/;
export const STK_FINAL_FAILURE_CODES: ReadonlySet<string> = new Set([
	"1",
	"2",
	"3",
	"4",
	"8",
	"17",
	"1019",
	"1025",
	"1032",
	"1037",
	"2001",
	"2028",
	"8006",
	"SFC_IC0003",
]);
