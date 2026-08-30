import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed, CSRF-safe OAuth `state` for benefit integrations (Discord, GitHub).
 *
 * When a customer clicks "Connect Discord" on the portal, we redirect them to
 * the provider's OAuth screen carrying a `state` parameter that the provider
 * echoes back to our callback. That `state` MUST be unforgeable and bound to
 * this specific link attempt — otherwise an attacker could drive our callback
 * with a `code` of their choosing and link THEIR external identity to a victim's
 * benefits (OAuth CSRF / login-CSRF).
 *
 * So `state` is an HMAC-signed envelope (same construction as the Daraja
 * callback token) carrying:
 *   - the portal bearer token (which itself resolves to the customer id),
 *   - the provider name (domain separation between Discord/GitHub),
 *   - an expiry (the link flow is short-lived).
 * The callback recomputes the HMAC and rejects anything it did not sign or that
 * has expired — in constant time. Nothing is stored server-side.
 *
 * Envelope: `<base64url(payload)>.<hmacHex>`, payload = `<expiryUnix>:<provider>:<portalToken>`.
 * The payload is base64url-encoded as one blob so the portal token's own `.`
 * separators can never be confused with the envelope separator.
 */

const SEPARATOR = ".";
const FIELD_SEP = ":";
const DEFAULT_TTL_SECONDS = 600; // 10 minutes — an OAuth round-trip is quick.

export type OAuthStateProvider = "DISCORD" | "GITHUB_REPOSITORY";

export interface OAuthStatePayload {
	portalToken: string;
	provider: OAuthStateProvider;
	/** Unix seconds after which the state is rejected. */
	expiresAt: number;
}

const sign = (encodedPayload: string, secret: string): string =>
	createHmac("sha256", secret).update(encodedPayload).digest("hex");

const encodePayload = (payload: OAuthStatePayload): string => {
	const raw = `${payload.expiresAt}${FIELD_SEP}${payload.provider}${FIELD_SEP}${payload.portalToken}`;
	return Buffer.from(raw, "utf8").toString("base64url");
};

const decodePayload = (encoded: string): OAuthStatePayload | null => {
	let raw: string;
	try {
		raw = Buffer.from(encoded, "base64url").toString("utf8");
	} catch {
		return null;
	}
	// Split into exactly 3 fields; the portal token may itself contain ':'? No —
	// portal tokens are `<uuid>.<hex>`, no colons — but be defensive and rejoin
	// any trailing fields into the token.
	const firstSep = raw.indexOf(FIELD_SEP);
	const secondSep = raw.indexOf(FIELD_SEP, firstSep + 1);
	if (firstSep <= 0 || secondSep <= firstSep) return null;
	const expiresAt = Number(raw.slice(0, firstSep));
	const provider = raw.slice(firstSep + 1, secondSep) as OAuthStateProvider;
	const portalToken = raw.slice(secondSep + 1);
	if (!Number.isFinite(expiresAt) || !provider || !portalToken) return null;
	return { expiresAt, provider, portalToken };
};

/**
 * Build a signed `state` for the given portal token + provider. `nowSeconds` is
 * injected (the caller passes `Date.now()/1000`) so this stays pure/testable.
 */
export const signOAuthState = (
	input: {
		portalToken: string;
		provider: OAuthStateProvider;
		nowSeconds: number;
		ttlSeconds?: number;
	},
	secret: string,
): string => {
	if (!input.portalToken || !secret) {
		throw new Error("oauth-state: portalToken and secret are required");
	}
	const payload: OAuthStatePayload = {
		portalToken: input.portalToken,
		provider: input.provider,
		expiresAt: input.nowSeconds + (input.ttlSeconds ?? DEFAULT_TTL_SECONDS),
	};
	const encoded = encodePayload(payload);
	return `${encoded}${SEPARATOR}${sign(encoded, secret)}`;
};

/**
 * Verify a `state`. Returns the payload when the signature is valid AND it has
 * not expired (per the injected `nowSeconds`); null otherwise. Constant-time
 * signature comparison.
 */
export const verifyOAuthState = (
	state: string | undefined | null,
	secret: string,
	nowSeconds: number,
): OAuthStatePayload | null => {
	if (!state || !secret) return null;
	const separatorIndex = state.lastIndexOf(SEPARATOR);
	if (separatorIndex <= 0) return null;

	const encoded = state.slice(0, separatorIndex);
	const provided = state.slice(separatorIndex + 1);
	const expected = sign(encoded, secret);

	if (provided.length !== expected.length) return null;
	if (
		!timingSafeEqual(
			Buffer.from(provided, "utf8"),
			Buffer.from(expected, "utf8"),
		)
	) {
		return null;
	}

	const payload = decodePayload(encoded);
	if (!payload) return null;
	if (payload.expiresAt < nowSeconds) return null; // expired
	return payload;
};
