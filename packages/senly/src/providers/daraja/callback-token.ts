import { createHmac } from "node:crypto";

import { darajaSettings } from "@/core/providers/daraja/settings";
import { constantTimeEqual } from "@/core/security/constant-time";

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
	if (!constantTimeEqual(provided, expected)) return null;
	return Number(expiresAt) > toUnixSeconds(now) ? intentId : null;
};

// Off by default: only a live callback proves Daraja preserves the `?t=` query param.
export const getCallbackTokenSecret = (): string =>
	darajaSettings()?.callbackTokenSecret ?? "";

// STRUCTURAL: this peek decides whether the raw posted body is STK-shaped, so it runs before decoding.
const stkCallbackNode = (body: unknown): Record<string, unknown> | null => {
	if (typeof body !== "object" || body === null) return null;
	const outer = (body as { Body?: unknown }).Body;
	if (typeof outer !== "object" || outer === null) return null;
	const stk = (outer as { stkCallback?: unknown }).stkCallback;
	if (typeof stk !== "object" || stk === null) return null;
	return stk as Record<string, unknown>;
};

export type StkCallbackBody = {
	Body: { stkCallback: Record<string, unknown> };
};

export const isStkCallbackBody = (body: unknown): body is StkCallbackBody =>
	stkCallbackNode(body) !== null;

// STRUCTURAL: the id is read from the still-undecoded body to resolve the intent.
export const extractStkCheckoutRequestId = (body: unknown): string | null => {
	const stk = stkCallbackNode(body);
	const id = stk?.CheckoutRequestID;
	return typeof id === "string" && id.length > 0 ? id : null;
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
