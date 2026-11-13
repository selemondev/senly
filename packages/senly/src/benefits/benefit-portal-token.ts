import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import { deriveInstanceKey } from "@/core/security/instance-key";

const SEPARATOR = ".";
const SESSION_ID_PATTERN =
	/^bps_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXPIRY_PATTERN = /^[0-9]{1,12}$/;

export type BenefitPortalTokenClaims = {
	sessionId: string;
	expiresAt: number;
};

const sign = (payload: string, secret: string): string =>
	createHmac("sha256", deriveInstanceKey(secret, "benefit-portal-token"))
		.update(`benefit-portal:${payload}`)
		.digest("base64url");

export const signBenefitPortalToken = (
	claims: BenefitPortalTokenClaims,
	secret: string,
): string => {
	if (!claims.sessionId || !claims.expiresAt || !secret) {
		throw new Error(
			"benefit-portal-token: sessionId, expiresAt and secret are all required",
		);
	}
	const payload = [claims.sessionId, claims.expiresAt].join(SEPARATOR);
	return `${payload}${SEPARATOR}${sign(payload, secret)}`;
};

export const verifyBenefitPortalToken = (
	token: string | undefined | null,
	secret: string,
): BenefitPortalTokenClaims | null => {
	if (!token || !secret) return null;
	const [sessionId, expiry, provided, ...rest] = token.split(SEPARATOR);
	if (
		rest.length > 0 ||
		sessionId === undefined ||
		expiry === undefined ||
		provided === undefined ||
		!SESSION_ID_PATTERN.test(sessionId) ||
		!EXPIRY_PATTERN.test(expiry)
	) {
		return null;
	}
	const expected = sign(`${sessionId}${SEPARATOR}${expiry}`, secret);
	if (
		provided.length !== expected.length ||
		!timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
	) {
		return null;
	}
	return { sessionId, expiresAt: Number(expiry) };
};
