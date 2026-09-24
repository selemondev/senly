import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stateless bearer token for the customer benefit portal (`/benefits/:token`):
 * `customerId . HMAC(secret, "benefit-portal:" + customerId)`. Nothing is stored at
 * rest, and the domain prefix keeps it distinct from the Daraja callback token.
 * Stable per customer, so it works as a durable emailed magic link.
 *
 * No per-customer revocation: rotating the instance secret invalidates every portal token.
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
