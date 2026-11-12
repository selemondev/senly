import { Buffer } from "node:buffer";
import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";

import { deriveInstanceKey } from "@/core/security/instance-key";

const SEPARATOR = ".";
const FIELD_SEP = ":";
const DEFAULT_TTL_SECONDS = 600;

export type OAuthStateProvider = "DISCORD" | "GITHUB_REPOSITORY";

export interface OAuthStatePayload {
	portalToken: string;
	provider: OAuthStateProvider;
	nonceHash: string;
	expiresAt: number;
}

export interface OAuthFlowStart {
	state: string;
	nonceCookie: string;
}

const hashNonce = (nonce: string): string =>
	createHash("sha256").update(nonce).digest("hex");

const nonceCookieName = (provider: OAuthStateProvider): string =>
	`senly_oauth_${provider.toLowerCase()}`;

const cookieAttributes = (redirectUri: string): string[] => {
	const url = new URL(redirectUri);
	const secure = url.protocol === "https:";
	return [
		`Path=${url.pathname}`,
		"HttpOnly",
		...(secure ? ["Secure"] : []),
		"SameSite=Lax",
	];
};

const readCookie = (
	cookieHeader: string | null | undefined,
	name: string,
): string | null => {
	if (!cookieHeader) return null;
	for (const part of cookieHeader.split(";")) {
		const eq = part.indexOf("=");
		if (eq > 0 && part.slice(0, eq).trim() === name) {
			return part.slice(eq + 1).trim();
		}
	}
	return null;
};

const sign = (encodedPayload: string, secret: string): string =>
	createHmac("sha256", deriveInstanceKey(secret, "benefit-oauth-state"))
		.update(encodedPayload)
		.digest("hex");

const encodePayload = (payload: OAuthStatePayload): string => {
	const raw = `${payload.expiresAt}${FIELD_SEP}${payload.provider}${FIELD_SEP}${payload.nonceHash}${FIELD_SEP}${payload.portalToken}`;
	return Buffer.from(raw, "utf8").toString("base64url");
};

const decodePayload = (encoded: string): OAuthStatePayload | null => {
	let raw: string;
	try {
		raw = Buffer.from(encoded, "base64url").toString("utf8");
	} catch {
		return null;
	}
	const firstSep = raw.indexOf(FIELD_SEP);
	const secondSep = raw.indexOf(FIELD_SEP, firstSep + 1);
	const thirdSep = raw.indexOf(FIELD_SEP, secondSep + 1);
	if (firstSep <= 0 || secondSep <= firstSep || thirdSep <= secondSep) {
		return null;
	}
	const expiresAt = Number(raw.slice(0, firstSep));
	const provider = raw.slice(firstSep + 1, secondSep) as OAuthStateProvider;
	const nonceHash = raw.slice(secondSep + 1, thirdSep);
	const portalToken = raw.slice(thirdSep + 1);
	if (!Number.isFinite(expiresAt) || !provider || !nonceHash || !portalToken) {
		return null;
	}
	return { expiresAt, provider, nonceHash, portalToken };
};

export const signOAuthState = (
	input: {
		portalToken: string;
		provider: OAuthStateProvider;
		nonce: string;
		nowSeconds: number;
		ttlSeconds?: number;
	},
	secret: string,
): string => {
	if (!input.portalToken || !input.nonce || !secret) {
		throw new Error("oauth-state: portalToken, nonce and secret are required");
	}
	const payload: OAuthStatePayload = {
		portalToken: input.portalToken,
		provider: input.provider,
		nonceHash: hashNonce(input.nonce),
		expiresAt: input.nowSeconds + (input.ttlSeconds ?? DEFAULT_TTL_SECONDS),
	};
	const encoded = encodePayload(payload);
	return `${encoded}${SEPARATOR}${sign(encoded, secret)}`;
};

export const startOAuthFlow = (
	input: {
		portalToken: string;
		provider: OAuthStateProvider;
		nowSeconds: number;
		redirectUri: string;
		ttlSeconds?: number;
	},
	secret: string,
): OAuthFlowStart => {
	const ttlSeconds = input.ttlSeconds ?? DEFAULT_TTL_SECONDS;
	const nonce = randomBytes(32).toString("base64url");
	const state = signOAuthState({ ...input, nonce, ttlSeconds }, secret);
	const nonceCookie = [
		`${nonceCookieName(input.provider)}=${nonce}`,
		`Max-Age=${ttlSeconds}`,
		...cookieAttributes(input.redirectUri),
	].join("; ");
	return { state, nonceCookie };
};

export const clearOAuthNonceCookie = (
	provider: OAuthStateProvider,
	redirectUri: string,
): string =>
	[
		`${nonceCookieName(provider)}=`,
		"Max-Age=0",
		...cookieAttributes(redirectUri),
	].join("; ");

export const verifyOAuthState = (
	state: string | undefined | null,
	secret: string,
	nowSeconds: number,
	cookieHeader: string | undefined | null,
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
	if (payload.expiresAt < nowSeconds) return null;

	const nonce = readCookie(cookieHeader, nonceCookieName(payload.provider));
	if (!nonce) return null;
	const nonceHash = hashNonce(nonce);
	if (nonceHash.length !== payload.nonceHash.length) return null;
	if (
		!timingSafeEqual(
			Buffer.from(nonceHash, "utf8"),
			Buffer.from(payload.nonceHash, "utf8"),
		)
	) {
		return null;
	}
	return payload;
};
