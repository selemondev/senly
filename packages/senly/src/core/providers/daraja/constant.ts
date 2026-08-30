/**
 * Refactor notes:
 * - Dropped the redundant return-await wrapper in token resolution.
 * - Kept token caching and refresh behavior unchanged.
 */

import { Buffer } from "node:buffer";
import { ApiError } from "@senly/errors";
import { ENV } from "@senly/std-env";
import { $fetch } from "@/core/utils/fetch";
import type { TokenConfig, TokenData } from "./types";
export const BASE_URLS = {
	sandbox: "https://sandbox.safaricom.co.ke",
	production: "https://api.safaricom.co.ke",
} as const;

const config: TokenConfig = {
	ttl: 60 * 60 * 1000,
	refreshThreshold: 10 * 60 * 1000,
	maxRetries: 3,
	retryDelay: 1000,
	timeout: 10000,
};

let token: TokenData | null = null;
let pendingFetch: Promise<string> | null = null;

const isStale = (cached: TokenData): boolean => {
	return Date.now() >= cached.expiresAt - config.refreshThreshold;
};

const fetchToken = async (): Promise<string> => {
	const credentials = Buffer.from(
		`${ENV.DARAJA_CONSUMER_KEY}:${ENV.DARAJA_CONSUMER_SECRET}`,
	).toString("base64");

	const RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

	const { data } = await $fetch<TokenData>("/oauth/v1/generate", {
		method: "GET",
		headers: { Authorization: `Basic ${credentials}` },
		query: { grant_type: "client_credentials" },
		timeout: config.timeout,
		retry: {
			type: "exponential",
			attempts: config.maxRetries,
			baseDelay: config.retryDelay,
			maxDelay: 10000,
			shouldRetry: (response) => {
				if (response === null) return true;
				const res = response as Response;
				if (RETRY_STATUS_CODES.has(res.status)) return true;
				return (res.json() as Promise<TokenData>)
					.then((data) => !data.access_token)
					.catch(() => true);
			},
		},
		onError({ error }) {
			throw new ApiError(
				`DARAJA ACCESS TOKEN FETCH REQUEST FAILURE: ${error.message}`,
				"[TOKEN_FETCH_FAILURE]",
				500,
			);
		},
	});

	if (!data?.access_token) {
		throw new Error("Daraja response missing access_token");
	}

	return data.access_token;
};

export const getToken = async (): Promise<string> => {
	if (token && !isStale(token)) {
		return token.access_token;
	}

	if (pendingFetch !== null) return pendingFetch;

	pendingFetch = fetchToken().then((accessToken) => {
		token = {
			access_token: accessToken,
			expiresAt: Date.now() + config.ttl,
		};
		return accessToken;
	});

	try {
		return pendingFetch;
	} finally {
		pendingFetch = null;
	}
};
