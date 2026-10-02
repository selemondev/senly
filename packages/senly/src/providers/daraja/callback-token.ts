import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

// Backs up the Safaricom IP allowlist. `intentId.HMAC` needs no storage and avoids Daraja-banned
// substrings (mpesa/safaricom/sql/exe/cmd/query).

const SEPARATOR = ".";

const sign = (intentId: string, secret: string): string =>
	createHmac("sha256", secret).update(intentId).digest("hex");

export const signCallbackToken = (intentId: string, secret: string): string =>
	`${intentId}${SEPARATOR}${sign(intentId, secret)}`;

/** Returns the intent id the token attests to, or null when malformed or forged. */
export const verifyCallbackToken = (
	token: string | undefined | null,
	secret: string,
): string | null => {
	if (!token || !secret) return null;
	const separatorIndex = token.lastIndexOf(SEPARATOR);
	if (separatorIndex <= 0) return null;

	const intentId = token.slice(0, separatorIndex);
	const provided = token.slice(separatorIndex + 1);
	const expected = sign(intentId, secret);

	// Constant-time compare; lengths must match for timingSafeEqual.
	if (provided.length !== expected.length) return null;
	const matches = timingSafeEqual(
		Buffer.from(provided, "utf8"),
		Buffer.from(expected, "utf8"),
	);
	return matches ? intentId : null;
};

// Read from `process.env` because the STK-push worker cannot reach `options`. Off by default because
// only a live callback proves Daraja preserves the `?t=` query param.
export const getCallbackTokenSecret = (): string =>
	process.env.DARAJA_CALLBACK_TOKEN_SECRET?.trim() ?? "";

// STRUCTURAL: this peek decides whether the raw posted body is STK-shaped, so it runs before decoding.
const stkCallbackNode = (body: unknown): Record<string, unknown> | null => {
	if (typeof body !== "object" || body === null) return null;
	const outer = (body as { Body?: unknown }).Body;
	if (typeof outer !== "object" || outer === null) return null;
	const stk = (outer as { stkCallback?: unknown }).stkCallback;
	if (typeof stk !== "object" || stk === null) return null;
	return stk as Record<string, unknown>;
};

/** Just enough to tell an STK result from the other results sharing the route. */
export type StkCallbackBody = {
	Body: { stkCallback: Record<string, unknown> };
};

export const isStkCallbackBody = (body: unknown): body is StkCallbackBody =>
	stkCallbackNode(body) !== null;

/** The CheckoutRequestID the route resolves to the intent the token must match. */
// STRUCTURAL: the id is read from the still-undecoded body to resolve the intent.
export const extractStkCheckoutRequestId = (body: unknown): string | null => {
	const stk = stkCallbackNode(body);
	const id = stk?.CheckoutRequestID;
	return typeof id === "string" && id.length > 0 ? id : null;
};

/** Returns a rejection reason or null; only STK callbacks carry a token, so other results pass. */
// STRUCTURAL: runs on the raw body of a route shared with result types that must pass through untouched.
export const checkStkCallbackToken = (
	body: unknown,
	token: string | undefined | null,
	secret: string,
	expectedIntentId: string | null | undefined,
): "missing_or_invalid_token" | "intent_mismatch" | null => {
	if (!secret) return null;
	if (!isStkCallbackBody(body)) return null;
	const attestedIntentId = verifyCallbackToken(token, secret);
	if (!attestedIntentId) return "missing_or_invalid_token";
	if (!expectedIntentId || attestedIntentId !== expectedIntentId) {
		return "intent_mismatch";
	}
	return null;
};
