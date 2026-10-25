import { Buffer } from "node:buffer";

import { ApiError } from "@senly/errors";
import { ENV } from "@senly/std-env";

import { realClock } from "@/core/context/clock";
import { $tokenFetch } from "@/core/utils/fetch";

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
	timeout: 5000,
};

const RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const MAX_RETRY_DELAY = 10000;
// Status polls call getToken per candidate; without a cooldown each one would wait out the
// full retry budget during an OAuth outage and back up the payment queue.
const FAILURE_COOLDOWN = 30 * 1000;
// Daraja counts expires_in from when it issued the token, before the response arrived here.
const EXPIRY_MARGIN = 60 * 1000;

let token: TokenData | null = null;
let pendingFetch: Promise<string> | null = null;
let lastFailure: { error: ApiError; at: number } | null = null;

const isStale = (cached: TokenData): boolean => {
	return (
		realClock.now().getTime() >= cached.expiresAt - config.refreshThreshold
	);
};

const unexpiredToken = (): string | null =>
	token !== null && realClock.now().getTime() < token.expiresAt - EXPIRY_MARGIN
		? token.access_token
		: null;

type TokenAttempt =
	| { accessToken: string }
	| { reason: string; retryable: boolean };

const requestToken = async (credentials: string): Promise<TokenAttempt> => {
	try {
		const { data, error } = await $tokenFetch<TokenData>("/oauth/v1/generate", {
			method: "GET",
			headers: { Authorization: `Basic ${credentials}` },
			query: { grant_type: "client_credentials" },
			timeout: config.timeout,
		});
		if (error) {
			return {
				reason: error.message ?? `${error.status} ${error.statusText}`,
				retryable: RETRY_STATUS_CODES.has(error.status),
			};
		}
		if (!data?.access_token) {
			return { reason: "response missing access_token", retryable: true };
		}
		return { accessToken: data.access_token };
	} catch (cause) {
		return {
			reason: cause instanceof Error ? cause.message : String(cause),
			retryable: true,
		};
	}
};

const fetchToken = async (): Promise<string> => {
	const credentials = Buffer.from(
		`${ENV.DARAJA_CONSUMER_KEY}:${ENV.DARAJA_CONSUMER_SECRET}`,
	).toString("base64");

	for (let attempt = 0; ; attempt += 1) {
		const result = await requestToken(credentials);
		if ("accessToken" in result) return result.accessToken;
		if (!result.retryable || attempt >= config.maxRetries) {
			throw new ApiError(
				`DARAJA ACCESS TOKEN FETCH REQUEST FAILURE: ${result.reason}`,
				"[TOKEN_FETCH_FAILURE]",
				500,
			);
		}
		const delay = Math.min(config.retryDelay * 2 ** attempt, MAX_RETRY_DELAY);
		const wait = Promise.withResolvers<void>();
		setTimeout(wait.resolve, delay);
		await wait.promise;
	}
};

export const getToken = async (): Promise<string> => {
	if (token && !isStale(token)) {
		return token.access_token;
	}

	if (pendingFetch !== null) return pendingFetch;

	if (
		lastFailure !== null &&
		realClock.now().getTime() - lastFailure.at < FAILURE_COOLDOWN
	) {
		const cached = unexpiredToken();
		if (cached !== null) return cached;
		throw lastFailure.error;
	}

	pendingFetch = fetchToken()
		.then(
			(accessToken) => {
				token = {
					access_token: accessToken,
					expiresAt: realClock.now().getTime() + config.ttl,
				};
				lastFailure = null;
				return accessToken;
			},
			(error: ApiError) => {
				lastFailure = { error, at: realClock.now().getTime() };
				const cached = unexpiredToken();
				if (cached !== null) return cached;
				throw error;
			},
		)
		.finally(() => {
			pendingFetch = null;
		});

	return pendingFetch;
};
