import { createHmac, timingSafeEqual } from "node:crypto";

import { realClock } from "@/core/context/clock";

const PAY_BUTTON_PREFIX = "senly:pay:";
const DEFAULT_BUTTON_TTL_SECONDS = 7 * 24 * 60 * 60;

export const constantTimeEquals = (a: string, b: string): boolean => {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	if (left.length !== right.length) return false;
	return timingSafeEqual(left, right);
};

export const computeMetaHubSignature = (
	rawBody: string | Uint8Array,
	appSecret: string,
): string => {
	const digest = createHmac("sha256", appSecret).update(rawBody).digest("hex");
	return `sha256=${digest}`;
};

export const verifyMetaHubSignature = (
	rawBody: string | Uint8Array,
	signatureHeader: string | null | undefined,
	appSecret: string,
): boolean => {
	if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
	const expected = computeMetaHubSignature(rawBody, appSecret);
	return constantTimeEquals(signatureHeader, expected);
};

export const signPayButtonPayload = (
	invoiceId: string,
	secret: string,
	nowDate: Date = realClock.now(),
	ttlSeconds: number = DEFAULT_BUTTON_TTL_SECONDS,
): string => {
	const exp = Math.floor(nowDate.getTime() / 1000) + ttlSeconds;
	const message = `${PAY_BUTTON_PREFIX}${invoiceId}:${exp}`;
	const sig = createHmac("sha256", secret)
		.update(message)
		.digest("hex")
		.slice(0, 16);
	return `${message}:${sig}`;
};

export const verifyPayButtonPayload = (
	payload: string,
	secret: string,
	nowDate: Date = realClock.now(),
): { invoiceId: string } | null => {
	if (!payload.startsWith(PAY_BUTTON_PREFIX)) return null;
	const rest = payload.slice(PAY_BUTTON_PREFIX.length);
	const parts = rest.split(":");
	if (parts.length !== 3) return null;
	const [invoiceId, expRaw, providedSig] = parts;
	if (!invoiceId || !expRaw || !providedSig) return null;
	const exp = Number(expRaw);
	if (!Number.isInteger(exp)) return null;
	const nowUnix = Math.floor(nowDate.getTime() / 1000);
	if (exp < nowUnix) return null;

	const message = `${PAY_BUTTON_PREFIX}${invoiceId}:${exp}`;
	const expectedSig = createHmac("sha256", secret)
		.update(message)
		.digest("hex")
		.slice(0, 16);
	if (!constantTimeEquals(providedSig, expectedSig)) return null;
	return { invoiceId };
};

export const isSignedPayButtonPayload = (payload: string): boolean =>
	payload.startsWith(PAY_BUTTON_PREFIX);

export const phoneToWaId = (normalizedPhone: string): string =>
	normalizedPhone.replace(/^\+/, "");
