import { Buffer } from "node:buffer";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { deriveInstanceKey } from "@/core/security/instance-key";

const SESSION_PREFIX = "cps";
const SEPARATOR = ".";
const SESSION_ID_PATTERN = /^cps_[0-9a-f]{32}$/;
const CUSTOMER_ID_PATTERN = /^cus_[0-9A-Za-z-]{1,64}$/;
const EXPIRY_PATTERN = /^[0-9]{1,12}$/;

export type CustomerPortalTokenClaims = {
	sessionId: string;
	customerId: string;
	expiresAt: number;
};

const sign = (payload: string, secret: string): string =>
	createHmac("sha256", deriveInstanceKey(secret, "customer-portal-token"))
		.update(`customer-portal:${payload}`)
		.digest("base64url");

export const generateCustomerPortalSessionId = (): string =>
	`${SESSION_PREFIX}_${randomBytes(16).toString("hex")}`;

export const signCustomerPortalToken = (
	claims: CustomerPortalTokenClaims,
	secret: string,
): string => {
	const payload = [claims.sessionId, claims.customerId, claims.expiresAt].join(
		SEPARATOR,
	);
	return `${payload}${SEPARATOR}${sign(payload, secret)}`;
};

export const verifyCustomerPortalToken = (
	token: string,
	secret: string,
): CustomerPortalTokenClaims | null => {
	if (!token || !secret) return null;
	const [sessionId, customerId, expiry, provided, ...rest] =
		token.split(SEPARATOR);
	if (
		rest.length > 0 ||
		sessionId === undefined ||
		customerId === undefined ||
		expiry === undefined ||
		provided === undefined ||
		!SESSION_ID_PATTERN.test(sessionId) ||
		!CUSTOMER_ID_PATTERN.test(customerId) ||
		!EXPIRY_PATTERN.test(expiry)
	) {
		return null;
	}
	const expected = sign(token.slice(0, token.lastIndexOf(SEPARATOR)), secret);
	if (
		provided.length !== expected.length ||
		!timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
	) {
		return null;
	}
	return { sessionId, customerId, expiresAt: Number(expiry) };
};
