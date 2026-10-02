import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

// Stateless and stable per customer so it works as an emailed magic link; the "benefit-portal:" prefix
// keeps it distinct from the Daraja callback token. Rotating the secret is the only way to revoke it.

const SEPARATOR = ".";
const INFO_PREFIX = "benefit-portal:";

const sign = (customerId: string, secret: string): string =>
	createHmac("sha256", secret)
		.update(`${INFO_PREFIX}${customerId}`)
		.digest("hex");

/** An unauthenticated bearer capability. */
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

/** Returns the customer id the token attests to, or null when malformed or forged. */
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
