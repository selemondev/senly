import { createHmac } from "node:crypto";

import * as z from "zod";

import { darajaSettings } from "@/core/providers/daraja/settings";
import { constantTimeEqual } from "@/core/security/constant-time";
import { type JsonValue, jsonValueSchema } from "@/core/utils/metadata";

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

const stkCallbackBodySchema = z.object({
	Body: z.object({
		stkCallback: z.record(z.string(), jsonValueSchema.optional()),
	}),
});

export type StkCallbackBody = {
	Body: { stkCallback: Record<string, JsonValue | undefined> };
};

export const isStkCallbackBody = (body: unknown): body is StkCallbackBody =>
	stkCallbackBodySchema.safeParse(body).success;

export const extractStkCheckoutRequestId = (body: unknown): string | null => {
	const parsed = stkCallbackBodySchema.safeParse(body);
	if (!parsed.success) return null;
	const id = z
		.string()
		.min(1)
		.safeParse(parsed.data.Body.stkCallback.CheckoutRequestID);
	return id.success ? id.data : null;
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
