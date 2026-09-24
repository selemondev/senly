import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed callback URL token: defense-in-depth on top of the Safaricom IP
 * allowlist, not instead of it. `token = intentId . HMAC(secret, intentId)`
 * needs no storage and avoids Daraja-banned substrings (mpesa/safaricom/sql/
 * exe/cmd/query). The route also requires the token's intent to match the one
 * the body's CheckoutRequestID names, which closes cross-intent replay.
 */

const SEPARATOR = ".";

const sign = (intentId: string, secret: string): string =>
	createHmac("sha256", secret).update(intentId).digest("hex");

/** The callback token for a payment intent (a path segment). */
export const signCallbackToken = (intentId: string, secret: string): string =>
	`${intentId}${SEPARATOR}${sign(intentId, secret)}`;

/**
 * Verify a callback token in constant time. Returns the intent id it attests to
 * when valid, or null when the token is malformed or its signature does not
 * match — the caller rejects on null.
 */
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

/**
 * Read from `process.env` because the signing STK-push worker cannot reach
 * `options`. Off by default, on its own variable: the token travels as a `?t=`
 * query param and only the live gateway can confirm Daraja preserves it, so
 * operators set `DARAJA_CALLBACK_TOKEN_SECRET` after validating a real callback.
 */
export const getCallbackTokenSecret = (): string =>
	process.env.DARAJA_CALLBACK_TOKEN_SECRET?.trim() ?? "";

/** The `Body.stkCallback` node of a raw callback body, or null if not STK-shaped. */
// STRUCTURAL: this peek is what decides whether the body is STK-shaped at all,
// so it runs before any decoding — its input is the raw JSON Safaricom posted
// to the shared callback route and has no domain type yet.
const stkCallbackNode = (body: unknown): Record<string, unknown> | null => {
	if (typeof body !== "object" || body === null) return null;
	const outer = (body as { Body?: unknown }).Body;
	if (typeof outer !== "object" || outer === null) return null;
	const stk = (outer as { stkCallback?: unknown }).stkCallback;
	if (typeof stk !== "object" || stk === null) return null;
	return stk as Record<string, unknown>;
};

/**
 * The minimal STK shape the token layer discriminates on: enough to tell an
 * STK result apart from the transaction-status, reversal and C2B results that
 * share the route, and to let a caller reach the node without re-checking.
 */
export type StkCallbackBody = {
	Body: { stkCallback: Record<string, unknown> };
};

/** Whether a raw callback body is an STK push result (`Body.stkCallback`). */
export const isStkCallbackBody = (body: unknown): body is StkCallbackBody =>
	stkCallbackNode(body) !== null;

/**
 * The CheckoutRequestID an STK callback body names (the intent's
 * provider_transaction_id), or null when absent. The route resolves this to the
 * intent whose id the token must match, giving the token its per-intent binding.
 */
// STRUCTURAL: the CheckoutRequestID has to be recovered from the still-undecoded
// body in order to resolve the intent, so there is no parsed type to accept here.
export const extractStkCheckoutRequestId = (body: unknown): string | null => {
	const stk = stkCallbackNode(body);
	const id = stk?.CheckoutRequestID;
	return typeof id === "string" && id.length > 0 ? id : null;
};

/**
 * Returns a rejection reason, or null to allow. Inactive without a secret, and
 * scoped to STK callbacks because the shared route also carries tokenless
 * transaction-status, reversal and C2B results. The token must verify and
 * attest to `expectedIntentId`, defeating cross-intent replay.
 */
// STRUCTURAL: the token check runs on the raw posted body before decoding, on a
// route shared with transaction-status, reversal and C2B results that must pass
// through untouched — so it accepts whatever Safaricom sent and discriminates.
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
