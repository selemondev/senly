import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed callback URL token — defense-in-depth ON TOP of the Safaricom IP
 * allowlist (not instead of it). Each STK push embeds an unguessable token in
 * its CallBackURL; the callback route re-derives and verifies it, so a request
 * that cleared the IP allowlist but did NOT arrive at a URL we signed is
 * rejected. This raises the bar beyond source IP alone (an attacker also needs
 * a URL bearing a valid signature).
 *
 * The token is a keyed HMAC of the payment-intent id, so it needs no storage and
 * no schema change: `token = intentId . HMAC(secret, intentId)`. It is
 * self-validating — the route recomputes the HMAC from the id carried in the
 * token and compares in constant time. It contains only url/path-safe
 * characters and no Daraja-banned substrings (mpesa/safaricom/sql/exe/cmd/
 * query), so it is safe as a callback-URL path segment or query param.
 *
 * PER-INTENT BINDING: the route not only verifies the token is one WE signed, it
 * also cross-checks that the intent the token attests to matches the intent named
 * by the callback body. The body carries a CheckoutRequestID (the intent's
 * provider_transaction_id); the route resolves that to the intent's id and requires
 * it to equal the token's embedded id. This closes cross-intent replay: a valid
 * token minted for intent A cannot authorize a forged STK callback that names
 * intent B, because A's id will not match B's.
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
 * The secret both sides use for the callback token. It MUST be identical at the
 * sign site (the STK-push worker, which has no access to `options`) and the
 * verify site (the callback route), so it is resolved from a single dedicated
 * environment variable read directly from `process.env` (the worker cannot reach
 * `options`).
 *
 * DELIBERATELY OFF BY DEFAULT and gated on its OWN variable (not the shared
 * webhook secret): the token travels as a `?t=` query param on the CallBackURL,
 * and whether Daraja preserves query params on delivery can only be confirmed
 * against the live gateway. An operator enables the layer by setting
 * `DARAJA_CALLBACK_TOKEN_SECRET` after validating that a real callback still
 * carries the token — so turning it on can never silently break existing STK
 * callbacks. Empty (the default) → the layer is inactive and the IP allowlist
 * stands alone.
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
 * Decide whether a Daraja callback must be rejected for a bad token. Returns a
 * reason string to reject, or null to allow. The check is:
 *  - inactive when no secret is configured (opt-in),
 *  - scoped to STK callbacks only — the route is shared with
 *    transaction-status/reversal/c2b results that never carry a token, so those
 *    must pass through untouched, and
 *  - PER-INTENT BOUND: the token must both verify AND attest to `expectedIntentId`
 *    (the id the caller resolved from the body's CheckoutRequestID). A token valid
 *    for a different intent — or a body whose intent cannot be resolved — is
 *    rejected, defeating cross-intent replay.
 * Kept pure (token + expected intent resolved by the caller) so it is trivially
 * testable.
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
