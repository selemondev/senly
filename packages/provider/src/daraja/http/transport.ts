import { initialTransition, transition } from "xstate";
import * as z from "zod";

import {
	API_HOSTS,
	type ConnectionSettings,
	getConsumerCredentials,
	localSandboxUrl,
} from "../protocol/settings";
import type {
	ClientOptions,
	TransportResponse,
	TransportRequest,
} from "./endpoint";
import { createTokenCache } from "./oauth";
import { requestMachine } from "./request.machine";
import { runWithSignal } from "./signal";

const TOKEN_REJECTIONS = new Set(["400.003.01", "401.002.01", "404.001.03"]);
const endpoint = z.string().regex(/^\/[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)*$/);
const responseBody = z.looseObject({
	errorCode: z.string().optional(),
	errorMessage: z.string().optional(),
});

function apiHost(settings: ConnectionSettings) {
	if (settings.environment === "sandbox")
		return localSandboxUrl(settings.apiUrl) ?? API_HOSTS.sandbox;
	return settings.environment === "production" ? API_HOSTS.production : "";
}

export function openTransport(
	settings: ConnectionSettings,
	markRequestNotSent: ClientOptions["markRequestNotSent"],
	fetcher: typeof globalThis.fetch = globalThis.fetch,
) {
	const host = apiHost(settings);
	const primary = getConsumerCredentials(settings, "primary");
	const payout = getConsumerCredentials(settings, "b2c");
	const primaryTokenCache = createTokenCache(host, primary, fetcher);
	const payoutTokenCache =
		payout.key === primary.key && payout.secret === primary.secret
			? primaryTokenCache
			: createTokenCache(host, payout, fetcher);

	async function request({
		app,
		path,
		body,
		signal,
		callDeadline,
	}: TransportRequest): Promise<TransportResponse> {
		let [state] = initialTransition(requestMachine);
		try {
			if (
				!host ||
				(app !== "primary" && app !== "b2c") ||
				!endpoint.safeParse(path).success
			)
				throw new TypeError("Invalid Daraja request.");
			const remainingMs = callDeadline - Date.now();
			if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0)
				throw new Error("Daraja deadline expired.");
			const deadlineSignal = AbortSignal.any([
				signal,
				AbortSignal.timeout(remainingMs),
			]);
			const tokenCache =
				app === "primary" ? primaryTokenCache : payoutTokenCache;
			for (;;) {
				const token = await tokenCache.get(deadlineSignal);
				deadlineSignal.throwIfAborted();
				if (Date.now() >= Math.min(callDeadline, token.expiresAt))
					throw new Error("Daraja deadline expired.");
				if (!tokenCache.isCurrent(token)) continue;
				[state] = transition(requestMachine, state, { type: "SEND" });
				const { response, parsed } = await runWithSignal(
					deadlineSignal,
					async () => {
						const response = await fetcher(host + path, {
							method: "POST",
							headers: {
								Authorization: "Bearer " + token.value,
								"Content-Type": "application/json",
							},
							body,
							redirect: "error",
							signal: deadlineSignal,
						});
						const parsed = responseBody.safeParse(
							await response.json().catch(() => null),
						);
						return { response, parsed };
					},
				);
				const { status } = response;
				if (
					status === 401 ||
					((status === 400 || status === 404) &&
						TOKEN_REJECTIONS.has(parsed.data?.errorCode ?? ""))
				) {
					tokenCache.invalidate(token);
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
	}
	return { request, checkCredentials: primaryTokenCache.checkCredentials };
}

export function createTransport(
	settings: ConnectionSettings,
	markRequestNotSent: ClientOptions["markRequestNotSent"],
	fetcher: typeof globalThis.fetch = globalThis.fetch,
) {
	return openTransport(settings, markRequestNotSent, fetcher).request;
}
