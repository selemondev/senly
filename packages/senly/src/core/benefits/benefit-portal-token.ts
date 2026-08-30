import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stateless bearer token for the customer benefit portal (`/benefits/:token`).
 *
 * The token is a keyed HMAC of the customer id, mirroring the Daraja callback
 * token pattern: `token = customerId . HMAC(secret, "benefit-portal:" + customerId)`.
 * It is self-validating and stores NOTHING at rest — the strongest secure-by-
 * default posture for a bearer capability: a database dump reveals no live portal
 * links, because there is nothing to reveal. The portal route recomputes the HMAC
 * from the id carried in the token and compares in constant time.
 *
 * Per-customer and stable (the same customer always gets the same link across
 * renewals and additional benefits), so it can be minted once and emailed as a
 * durable magic link. The domain-separated info prefix ("benefit-portal:")
 * ensures a token minted here can never be confused with the Daraja callback
 * token even though both are HMACs of an id under the same instance secret.
 *
 * REVOCATION: individual revocation would require a per-customer nonce column
 * folded into the HMAC input (rotate the nonce to invalidate). Deferred; today,
 * rotating the instance secret invalidates all portal tokens at once.
 */

const SEPARATOR = ".";
const INFO_PREFIX = "benefit-portal:";

const sign = (customerId: string, secret: string): string =>
	createHmac("sha256", secret)
		.update(`${INFO_PREFIX}${customerId}`)
		.digest("hex");

/** The portal token for a customer (an unauthenticated bearer capability). */
export const signBenefitPortalToken = (
	customerId: string,
	secret: string,
): string => {
	if (!customerId || !secret) {
		throw new Error(
			"benefit-portal-token: customerId and secret are both required",
		);
	}
	return `${customerId}${SEPARATOR}${sign(customerId, secret)}`;
};

/**
 * Verify a portal token in constant time. Returns the customer id it attests to
 * when valid, or null when malformed or the signature does not match — the
 * caller rejects on null.
 */
export const verifyBenefitPortalToken = (
	token: string | undefined | null,
	secret: string,
): string | null => {
	if (!token || !secret) return null;
	const separatorIndex = token.lastIndexOf(SEPARATOR);
	if (separatorIndex <= 0) return null;

	const customerId = token.slice(0, separatorIndex);
	const provided = token.slice(separatorIndex + 1);
	const expected = sign(customerId, secret);

	if (provided.length !== expected.length) return null;
	const matches = timingSafeEqual(
		Buffer.from(provided, "utf8"),
		Buffer.from(expected, "utf8"),
	);
	return matches ? customerId : null;
};
