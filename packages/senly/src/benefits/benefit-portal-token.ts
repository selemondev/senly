import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import { realClock } from "@/core/context/clock";
import { deriveInstanceKey } from "@/core/security/instance-key";

// Stateless and stable per customer so it works as an emailed magic link; rotating the secret is the only way to revoke it.

const SEPARATOR = ".";
const INFO_PREFIX = "benefit-portal:";
// A fixed date keeps the token stateless; a deployment that upgrades later gets a shorter window.
const LEGACY_TOKENS_ACCEPTED_UNTIL_MS = Date.UTC(2026, 11, 8);

const sign = (customerId: string, key: string | Uint8Array): string =>
	createHmac("sha256", key).update(`${INFO_PREFIX}${customerId}`).digest("hex");

const matches = (provided: string, expected: string): boolean =>
	provided.length === expected.length &&
	timingSafeEqual(Buffer.from(provided, "utf8"), Buffer.from(expected, "utf8"));

export const signBenefitPortalToken = (
	customerId: string,
	secret: string,
): string => {
	if (!customerId || !secret) {
		throw new Error(
			"benefit-portal-token: customerId and secret are both required",
		);
	}
	return `${customerId}${SEPARATOR}${sign(customerId, deriveInstanceKey(secret, "benefit-portal-token"))}`;
};

export const verifyBenefitPortalToken = (
	token: string | undefined | null,
	secret: string,
): string | null => {
	if (!token || !secret) return null;
	const separatorIndex = token.lastIndexOf(SEPARATOR);
	if (separatorIndex <= 0) return null;

	const customerId = token.slice(0, separatorIndex);
	const provided = token.slice(separatorIndex + 1);
	if (
		matches(
			provided,
			sign(customerId, deriveInstanceKey(secret, "benefit-portal-token")),
		)
	) {
		return customerId;
	}
	return realClock.now().getTime() < LEGACY_TOKENS_ACCEPTED_UNTIL_MS &&
		matches(provided, sign(customerId, secret))
		? customerId
		: null;
};
