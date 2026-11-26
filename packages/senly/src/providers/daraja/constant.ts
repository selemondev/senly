import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { createProviderLog } from "@senly/logger";

import { realClock } from "@/core/context/clock";
import type { RedisClient } from "@/core/types/redis";
import { $tokenFetch } from "@/core/utils/fetch";

import {
	DARAJA_APPS,
	type DarajaApp,
	darajaConsumerCredentials,
	darajaTokenApp,
} from "./apps";
import { DARAJA_TOKEN_FETCH_FAILURE_CODE } from "./initiation-outcome";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import { requireDarajaSettings } from "./settings";
import type { TokenConfig, TokenData } from "./types";
export const DARAJA_CALL_TIMEOUT_MS = 30_000;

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
const FAILURE_COOLDOWN = 30 * 1000;
const EXPIRY_MARGIN = 60 * 1000;
const SHARED_REFRESH_LEASE = 30 * 1000;
const SHARED_REFRESH_WAIT = 10 * 1000;
const TOKEN_ACQUIRE_BUDGET = DARAJA_CALL_TIMEOUT_MS - 2 * 1000;
const SHARED_POLL_INTERVAL = 200;

type SharedStore = {
	get: RedisClient["get"];
	set: RedisClient["set"];
	setIfAbsent: NonNullable<RedisClient["setIfAbsent"]>;
	delIfValue: NonNullable<RedisClient["delIfValue"]>;
};

type TokenState = {
	token: TokenData | null;
	pendingFetch: Promise<string> | null;
	lastFailure: { error: ApiError; at: number } | null;
};

const emptyState = (): TokenState => ({
	token: null,
	pendingFetch: null,
	lastFailure: null,
});

const states: Record<DarajaApp, TokenState> = {
	primary: emptyState(),
	b2c: emptyState(),
};
let sharedStore: SharedStore | null = null;
const leaseWaitTimeouts = new WeakSet<ApiError>();

const isStale = (cached: TokenData): boolean => {
	return (
		realClock.now().getTime() >=
		(cached.refreshAt ?? cached.expiresAt - config.refreshThreshold)
	);
};

const unexpiredToken = (state: TokenState): string | null =>
	state.token !== null &&
	realClock.now().getTime() < state.token.expiresAt - EXPIRY_MARGIN
		? state.token.access_token
		: null;

const tokenFetchFailure = (message: string): ApiError =>
	new ApiError(message, DARAJA_TOKEN_FETCH_FAILURE_CODE, 500);

const sleep = (ms: number): Promise<void> => {
	const wait = Promise.withResolvers<void>();
	setTimeout(wait.resolve, ms);
	return wait.promise;
};

type TokenResponse = {
	access_token?: string;
	expires_in?: string | number;
};

type TokenAttempt =
	| { accessToken: string; lifetimeMs: number }
	| { reason: string; retryable: boolean };

const requestToken = async (credentials: string): Promise<TokenAttempt> => {
	try {
		const { data, error } = await $tokenFetch<TokenResponse>(
			"/oauth/v1/generate",
			{
				method: "GET",
				headers: { Authorization: `Basic ${credentials}` },
				query: { grant_type: "client_credentials" },
				timeout: config.timeout,
			},
		);
		if (error) {
			return {
				reason: error.message ?? `${error.status} ${error.statusText}`,
				retryable: RETRY_STATUS_CODES.has(error.status),
			};
		}
		if (!data?.access_token) {
			return { reason: "response missing access_token", retryable: true };
		}
		return {
			accessToken: data.access_token,
			lifetimeMs: lifetimeFrom(data.expires_in),
		};
	} catch (cause) {
		return {
			reason: cause instanceof Error ? cause.message : String(cause),
			retryable: true,
		};
	}
};

const lifetimeFrom = (expiresIn: unknown): number => {
	const seconds = Number(expiresIn);
	return Number.isFinite(seconds) && seconds > 0
		? Math.min(seconds * 1000, config.ttl)
		: config.ttl;
};

const fetchToken = async (
	app: DarajaApp,
	deadline: number,
): Promise<{ accessToken: string; lifetimeMs: number }> => {
	const consumer = darajaConsumerCredentials(requireDarajaSettings(), app);
	const credentials = Buffer.from(
		`${consumer.key}:${consumer.secret}`,
	).toString("base64");

	for (let attempt = 0; ; attempt += 1) {
		const result = await requestToken(credentials);
		if ("accessToken" in result) return result;
		const delay = Math.min(config.retryDelay * 2 ** attempt, MAX_RETRY_DELAY);
		if (
			!result.retryable ||
			attempt >= config.maxRetries ||
			realClock.now().getTime() + delay + config.timeout > deadline
		) {
			throw tokenFetchFailure(
				`DARAJA ACCESS TOKEN FETCH REQUEST FAILURE: ${result.reason}`,
			);
		}
		await sleep(delay);
	}
};

const issueToken = async (
	app: DarajaApp,
	deadline: number,
): Promise<TokenData> => {
	const { accessToken, lifetimeMs } = await fetchToken(app, deadline);
	const issuedAt = realClock.now().getTime();
	return {
		access_token: accessToken,
		expiresAt: issuedAt + lifetimeMs,
		refreshAt:
			issuedAt + lifetimeMs - Math.min(config.refreshThreshold, lifetimeMs / 2),
	};
};

class RedisUnavailable {
	constructor(readonly cause: unknown) {}
}

const fromRedis = async <T>(
	operation: () => Promise<T>,
): Promise<T | RedisUnavailable> => {
	try {
		return await operation();
	} catch (cause) {
		return new RedisUnavailable(cause);
	}
};

type SharedKeys = {
	scope: string;
	token: string;
	lease: string;
	failure: string;
};

const sharedKeys = (app: DarajaApp): SharedKeys => {
	const scope = createHash("sha256")
		.update(darajaConsumerCredentials(requireDarajaSettings(), app).key)
		.digest("hex")
		.slice(0, 32);
	return {
		scope,
		token: `provider:daraja:oauth:${scope}:token`,
		lease: `provider:daraja:oauth:${scope}:refresh`,
		failure: `provider:daraja:oauth:${scope}:failure`,
	};
};

const errorCodeOf = (cause: unknown): string => {
	if (typeof cause === "object" && cause !== null && "code" in cause) {
		if (typeof cause.code === "string") return cause.code;
	}
	return cause instanceof Error ? cause.name : "unknown";
};

const issueWithoutRedis = (
	app: DarajaApp,
	unavailable: RedisUnavailable,
	keys: SharedKeys,
	deadline: number,
): Promise<TokenData> => {
	createProviderLog({
		action: "daraja.token.redis_unavailable",
		outcome: "degraded",
		provider: { provider: DARAJA_PROVIDER_ID },
		details: {
			error_code: errorCodeOf(unavailable.cause),
			consumer_key_fingerprint: keys.scope,
		},
	}).warn("Daraja access token issued without Redis sharing");
	return issueToken(app, deadline);
};

const refreshSharedToken = async (
	app: DarajaApp,
	store: SharedStore,
	keys: SharedKeys,
	lease: string,
	deadline: number,
): Promise<TokenData> => {
	try {
		const current = await fromRedis(() => store.get<TokenData>(keys.token));
		if (
			!(current instanceof RedisUnavailable) &&
			current !== null &&
			!isStale(current)
		) {
			return current;
		}
		const issued = await issueToken(app, deadline).catch(
			async (error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				await fromRedis(() =>
					store.set(keys.failure, message, FAILURE_COOLDOWN),
				);
				throw error;
			},
		);
		await fromRedis(() =>
			store.set(
				keys.token,
				issued,
				issued.expiresAt - realClock.now().getTime(),
			),
		);
		return issued;
	} finally {
		await fromRedis(() => store.delIfValue(keys.lease, lease));
	}
};

const sharedToken = async (
	app: DarajaApp,
	store: SharedStore,
	deadline: number,
): Promise<TokenData> => {
	const keys = sharedKeys(app);
	const state = states[app];
	const waitDeadline = Math.min(
		realClock.now().getTime() + SHARED_REFRESH_WAIT,
		deadline,
	);
	for (;;) {
		const shared = await fromRedis(() => store.get<TokenData>(keys.token));
		if (shared instanceof RedisUnavailable) {
			return issueWithoutRedis(app, shared, keys, deadline);
		}
		if (shared !== null) {
			if (!isStale(shared)) return shared;
			if (state.token === null || state.token.expiresAt < shared.expiresAt) {
				state.token = shared;
			}
		}
		const failure = await fromRedis(() => store.get<string>(keys.failure));
		if (typeof failure === "string") throw tokenFetchFailure(failure);
		const lease = randomUUID();
		const acquired = await fromRedis(() =>
			store.setIfAbsent(keys.lease, lease, SHARED_REFRESH_LEASE),
		);
		if (acquired instanceof RedisUnavailable) {
			return issueWithoutRedis(app, acquired, keys, deadline);
		}
		if (acquired) return refreshSharedToken(app, store, keys, lease, deadline);
		if (realClock.now().getTime() >= waitDeadline) {
			const timedOut = tokenFetchFailure(
				"DARAJA ACCESS TOKEN FETCH REQUEST FAILURE: another process held the refresh lease too long",
			);
			leaseWaitTimeouts.add(timedOut);
			throw timedOut;
		}
		await sleep(SHARED_POLL_INTERVAL);
	}
};

const obtainToken = (app: DarajaApp): Promise<TokenData> => {
	const deadline = realClock.now().getTime() + TOKEN_ACQUIRE_BUDGET;
	return sharedStore === null
		? issueToken(app, deadline)
		: sharedToken(app, sharedStore, deadline);
};

export const shareDarajaTokenThrough = (redis: RedisClient | null): void => {
	sharedStore =
		redis?.setIfAbsent && redis.delIfValue
			? {
					get: redis.get.bind(redis),
					set: redis.set.bind(redis),
					setIfAbsent: redis.setIfAbsent.bind(redis),
					delIfValue: redis.delIfValue.bind(redis),
				}
			: null;
	for (const app of DARAJA_APPS) states[app] = emptyState();
};

export const invalidateToken = async (rejected: string): Promise<void> => {
	for (const app of DARAJA_APPS) {
		const state = states[app];
		if (state.token?.access_token === rejected) state.token = null;
		const store = sharedStore;
		if (store === null) continue;
		const keys = sharedKeys(app);
		const shared = await fromRedis(() => store.get<TokenData>(keys.token));
		if (
			shared instanceof RedisUnavailable ||
			shared?.access_token !== rejected
		) {
			continue;
		}
		await fromRedis(() => store.delIfValue(keys.token, shared));
	}
};

export const getToken = async (requested: DarajaApp = "primary") => {
	const app = darajaTokenApp(requireDarajaSettings(), requested);
	const state = states[app];
	if (state.token && !isStale(state.token)) {
		return state.token.access_token;
	}

	if (state.pendingFetch !== null) return state.pendingFetch;

	if (
		state.lastFailure !== null &&
		realClock.now().getTime() - state.lastFailure.at < FAILURE_COOLDOWN
	) {
		const cached = unexpiredToken(state);
		if (cached !== null) return cached;
		throw state.lastFailure.error;
	}

	state.pendingFetch = obtainToken(app)
		.then(
			(issued) => {
				state.token = issued;
				state.lastFailure = null;
				return issued.access_token;
			},
			(error: ApiError) => {
				if (!leaseWaitTimeouts.has(error)) {
					state.lastFailure = { error, at: realClock.now().getTime() };
				}
				const cached = unexpiredToken(state);
				if (cached !== null) return cached;
				throw error;
			},
		)
		.finally(() => {
			state.pendingFetch = null;
		});

	return state.pendingFetch;
};
