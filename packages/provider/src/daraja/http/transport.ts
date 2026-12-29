import { Buffer } from "node:buffer";

import { initialTransition, transition } from "xstate";
import * as z from "zod";

import {
	DARAJA_HOSTS,
	type DarajaApp,
	type DarajaSettings,
	darajaConsumerCredentials,
	darajaTokenApp,
	localSandboxUrl,
} from "../protocol";
import type {
	DarajaClientOptions,
	DarajaFetchResponse,
	DarajaRequest,
} from "./endpoint";
import { requestMachine } from "./request.machine";

const TOKEN_REJECTIONS = new Set(["400.003.01", "401.002.01", "404.001.03"]);
const endpoint = z.string().regex(/^\/[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)*$/);
const tokenResponse = z.object({
	access_token: z.string().regex(/^[a-zA-Z0-9._~+/-]+=*$/),
	expires_in: z.union([z.string(), z.number()]).optional(),
});
const responseBody = z.looseObject({
	errorCode: z.string().optional(),
	errorMessage: z.string().optional(),
});

async function within<T>(signal: AbortSignal, run: () => Promise<T>) {
	signal.throwIfAborted();
	const cancelled = Promise.withResolvers<never>();
	const abort = () => cancelled.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try {
		return await Promise.race([run(), cancelled.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

const RETRYABLE_OAUTH_STATUSES = new Set([
	408, 409, 425, 429, 500, 502, 503, 504,
]);
const TOKEN_REQUEST_TIMEOUT_MS = 5000;
const RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
const FAILURE_COOLDOWN_MS = 30000;
const EXPIRY_MARGIN_MS = 60000;
type Token = { value: string; refreshAt: number; expiresAt: number };
type TokenReply =
	| { type: "issued"; token: Token }
	| { type: "refused"; status: number }
	| { type: "transient" | "invalid" };

async function issueToken(
	host: string,
	credentials: { key: string; secret: string },
	fetcher: typeof globalThis.fetch,
	caller?: AbortSignal,
): Promise<TokenReply> {
	const { key, secret } = credentials;
	if (!key?.trim() || !secret?.trim()) return { type: "invalid" };
	const authorization = Buffer.from(key + ":" + secret).toString("base64");
	const timeout = AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS);
	const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
	try {
		return await within<TokenReply>(signal, async () => {
			const response = await fetcher(
				host + "/oauth/v1/generate?grant_type=client_credentials",
				{
					method: "GET",
					headers: { Authorization: "Basic " + authorization },
					redirect: "error",
					signal,
				},
			);
			if (!response.ok) {
				await response.body?.cancel().catch(() => {});
				return RETRYABLE_OAUTH_STATUSES.has(response.status)
					? { type: "transient" }
					: { type: "refused", status: response.status };
			}
			const body: unknown = await response.json().catch(() => null);
			if (body === null) return { type: "invalid" };
			const result = tokenResponse.safeParse(body);
			if (!result.success) return { type: "transient" };
			const seconds = Number(result.data.expires_in);
			const ttl =
				Number.isFinite(seconds) && seconds > 0
					? Math.min(seconds * 1000, 3600000)
					: 3600000;
			const expiresAt = Date.now() + ttl;
			return {
				type: "issued",
				token: {
					value: result.data.access_token,
					refreshAt: expiresAt - Math.min(600000, ttl / 2),
					expiresAt,
				},
			};
		});
	} catch {
		return { type: "transient" };
	}
}

function apiHost(settings: DarajaSettings) {
	if (settings.environment === "sandbox")
		return localSandboxUrl(settings.apiUrl) ?? DARAJA_HOSTS.sandbox;
	return settings.environment === "production" ? DARAJA_HOSTS.production : "";
}

export async function probeDarajaCredentials(
	settings: DarajaSettings,
	signal: AbortSignal,
	fetcher = globalThis.fetch,
): Promise<"passed" | "failed" | "inconclusive"> {
	if (!Object.hasOwn(DARAJA_HOSTS, settings.environment)) return "inconclusive";
	const result = await issueToken(
		apiHost(settings),
		darajaConsumerCredentials(settings, "primary"),
		fetcher,
		signal,
	);
	if (result.type === "issued") return "passed";
	if (
		result.type === "refused" &&
		(result.status === 400 || result.status === 401)
	)
		return "failed";
	return "inconclusive";
}

function tokenCache(
	host: string,
	credentials: { key: string; secret: string },
	fetcher: typeof globalThis.fetch,
) {
	let cached: Token | undefined;
	let pending: Promise<Token> | undefined;
	let retryAt = 0;

	function fallback() {
		if (cached && Date.now() < cached.expiresAt - EXPIRY_MARGIN_MS)
			return cached;
		throw new Error("Daraja authentication failed.");
	}

	async function refresh(): Promise<Token> {
		for (let attempt = 0; ; attempt++) {
			const reply = await issueToken(host, credentials, fetcher);
			if (reply.type === "issued") {
				cached = reply.token;
				retryAt = 0;
				return cached;
			}
			const delay = RETRY_DELAYS_MS[attempt];
			if (reply.type === "transient" && delay !== undefined) {
				await new Promise<void>((resolve) => setTimeout(resolve, delay));
				continue;
			}
			if (reply.type !== "invalid") retryAt = Date.now() + FAILURE_COOLDOWN_MS;
			if (reply.type !== "transient") cached = undefined;
			return fallback();
		}
	}

	return {
		async get() {
			if (cached && Date.now() < cached.refreshAt) return cached;
			if (Date.now() < retryAt) return fallback();
			pending ??= refresh().finally(() => {
				pending = undefined;
			});
			return pending;
		},
		invalidate(rejected: Token) {
			if (cached === rejected) cached = undefined;
		},
	};
}

export function createDarajaTransport(
	settings: DarajaSettings,
	markRequestNotSent: DarajaClientOptions["markRequestNotSent"],
	fetcher: typeof globalThis.fetch = globalThis.fetch,
) {
	const host = apiHost(settings);
	const cacheFor = (app: DarajaApp) =>
		tokenCache(host, darajaConsumerCredentials(settings, app), fetcher);
	const primary = cacheFor("primary");
	const b2c =
		darajaTokenApp(settings, "b2c") === "primary" ? primary : cacheFor("b2c");

	return async function request({
		app,
		path,
		body,
		signal,
		callDeadline,
	}: DarajaRequest): Promise<DarajaFetchResponse> {
		let [state] = initialTransition(requestMachine);
		try {
			if (
				!host ||
				(app !== "primary" && app !== "b2c") ||
				!endpoint.safeParse(path).success
			)
				throw new TypeError("Invalid Daraja request.");
			const remaining = callDeadline - Date.now();
			if (!Number.isSafeInteger(remaining) || remaining <= 0)
				throw new Error("Daraja deadline expired.");
			const deadline = AbortSignal.any([
				signal,
				AbortSignal.timeout(remaining),
			]);
			const cache = app === "primary" ? primary : b2c;
			for (;;) {
				const token = await within(deadline, cache.get);
				deadline.throwIfAborted();
				if (Date.now() >= callDeadline)
					throw new Error("Daraja deadline expired.");
				[state] = transition(requestMachine, state, { type: "SEND" });
				const { response, parsed } = await within(deadline, async () => {
					const response = await fetcher(host + path, {
						method: "POST",
						headers: {
							Authorization: "Bearer " + token.value,
							"Content-Type": "application/json",
						},
						body,
						redirect: "error",
						signal: deadline,
					});
					const parsed = responseBody.safeParse(
						await response.json().catch(() => null),
					);
					return { response, parsed };
				});
				const { status } = response;
				if (
					status === 401 ||
					((status === 400 || status === 404) &&
						TOKEN_REJECTIONS.has(parsed.data?.errorCode ?? ""))
				) {
					cache.invalidate(token);
					[state] = transition(requestMachine, state, {
						type: "TOKEN_REJECTED",
						path,
					});
					if (state.matches("refreshing")) continue;
				}
				if (!parsed.success && (status === 403 || status === 429))
					return { data: null, error: { status } };
				if (!parsed.success || (status >= 300 && status < 400))
					throw new Error("Invalid Daraja response.");
				return response.ok
					? { data: parsed.data, error: null }
					: { error: { ...parsed.data, status }, data: null };
			}
		} catch {
			if (!state.matches("unsent"))
				throw new Error("Daraja request outcome is unknown.");
			const error = new Error("Daraja request was not sent.");
			markRequestNotSent(error);
			throw error;
		}
	};
}
