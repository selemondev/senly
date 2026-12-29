import { initialTransition, transition } from "xstate";
import * as z from "zod";

import { readDarajaBody } from "../protocol/json";
import {
	API_HOSTS,
	type ConnectionSettings,
	getConsumerCredentials,
	INVALID_TOKEN,
	localSandboxUrl,
} from "../protocol/settings";
import type {
	ClientOptions,
	TransportRequest,
	TransportResponse,
} from "./endpoint";
import { createTokenCache } from "./oauth";
import {
	PAYOUT_PATH,
	REVERSAL_PATH,
	refreshablePaths,
	requestMachine,
} from "./request.machine";
import { runWithSignal } from "./signal";

const TOKEN_REJECTIONS = new Set<string>([
	INVALID_TOKEN.c2b,
	INVALID_TOKEN.balance,
	INVALID_TOKEN.stkAndReversal,
]);
const transactionFields = [
	"MerchantRequestID",
	"CheckoutRequestID",
	"ConversationID",
	"OriginatorConversationID",
	"TransactionID",
	"ResultCode",
	"Result",
	"Response",
];
const startsPayment = new Set<string>([
	refreshablePaths.stkPush,
	REVERSAL_PATH,
	PAYOUT_PATH,
]);
const endpoint = z.string().regex(/^\/[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)*$/);
const responseBody = z.looseObject({
	errorCode: z.string().optional(),
	errorMessage: z.string().optional(),
});

function checkResponse(
	path: string,
	status: number,
	data: z.output<typeof responseBody>,
) {
	const hasTransaction = transactionFields.some((field) =>
		Object.hasOwn(data, field),
	);
	if (status === 200) {
		if ("errorCode" in data || "errorMessage" in data)
			throw new Error("Contradictory Daraja response.");
		if (
			startsPayment.has(path) &&
			(("ResultCode" in data &&
				data.ResultCode !== "0" &&
				data.ResultCode !== 0) ||
				"Result" in data ||
				(hasTransaction &&
					data.ResponseCode !== 0 &&
					data.ResponseCode !== "0"))
		)
			throw new Error("Ambiguous Daraja acknowledgement.");
	} else if (status < 400 || hasTransaction || "ResponseCode" in data) {
		throw new Error("Ambiguous Daraja response.");
	}
}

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
				const { status, data } = await runWithSignal(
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
						const { status } = response;
						if (status === 401) tokenCache.invalidate(token);
						const bytes = new Uint8Array(await response.arrayBuffer());
						try {
							return {
								status,
								data: readDarajaBody(bytes, responseBody.parse),
							};
						} catch (cause) {
							if (status === 403) return { status, data: null };
							throw cause;
						}
					},
				);
				if (!data) return { data: null, error: { status } };
				checkResponse(path, status, data);
				if (status === 200) return { data, error: null };

				const challenge =
					((status === 400 || status === 401 || status === 404) &&
						TOKEN_REJECTIONS.has(data.errorCode ?? "")) ||
					(status === 401 && data.errorCode === "unauthorized") ||
					(status === 401 &&
						path === refreshablePaths.pullTransactions &&
						data.errorCode === INVALID_TOKEN.pull);
				if (challenge) {
					tokenCache.invalidate(token);
					[state] = transition(requestMachine, state, {
						type: "TOKEN_REJECTED",
						path,
					});
					if (state.matches("refreshing")) continue;
				} else if (status === 401) {
					throw new Error("Unconfirmed Daraja authorization failure.");
				}
				return { error: { ...data, status }, data: null };
			}
		} catch {
			if (!state.matches("unsent"))
				throw new Error("Daraja request outcome is unknown.");
			const error = new Error("Daraja request was not sent.");
			markRequestNotSent(error);
			throw error;
		}
	}
	async function checkCredentials(signal: AbortSignal) {
		if (primaryTokenCache === payoutTokenCache)
			return primaryTokenCache.checkCredentials(signal);
		const results = await Promise.all([
			primaryTokenCache.checkCredentials(signal),
			payoutTokenCache.checkCredentials(signal),
		]);
		if (results.includes("failed")) return "failed" as const;
		return results.includes("inconclusive")
			? ("inconclusive" as const)
			: ("passed" as const);
	}
	return { request, checkCredentials };
}

export function createTransport(
	settings: ConnectionSettings,
	markRequestNotSent: ClientOptions["markRequestNotSent"],
	fetcher: typeof globalThis.fetch = globalThis.fetch,
) {
	return openTransport(settings, markRequestNotSent, fetcher).request;
}
