import { Buffer } from "node:buffer";

import * as z from "zod";

import { discardResponse } from "../../http";
import { runWithSignal } from "./signal";

const tokenResponse = z.object({
	error: z.never().optional(),
	errorCode: z.never().optional(),
	access_token: z.string().regex(/^[a-zA-Z0-9._~+/-]+=*$/),
	expires_in: z
		.union([z.string().regex(/^\d+$/).transform(Number), z.number()])
		.pipe(z.int().positive())
		.default(3600)
		.nullable()
		.catch(null),
});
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
	| { type: "transient"; previousToken: "retain" | "retire" }
	| { type: "invalid" };

async function issueToken(
	host: string,
	credentials: { key: string; secret: string },
	fetcher: typeof globalThis.fetch,
	caller: AbortSignal,
): Promise<TokenReply> {
	const { key, secret } = credentials;
	if (!key?.trim() || !secret?.trim()) return { type: "invalid" };
	const authorization = Buffer.from(key + ":" + secret).toString("base64");
	const timeout = AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS);
	const signal = AbortSignal.any([caller, timeout]);
	const requestedAt = Date.now();
	try {
		return await runWithSignal<TokenReply>(signal, async () => {
			const response = await fetcher(
				host + "/oauth/v1/generate?grant_type=client_credentials",
				{
					method: "GET",
					headers: { Authorization: "Basic " + authorization },
					redirect: "error",
					signal,
				},
			);
			if (response.status !== 200) {
				await discardResponse(response);
				return RETRYABLE_OAUTH_STATUSES.has(response.status)
					? { type: "transient", previousToken: "retain" }
					: { type: "refused", status: response.status };
			}
			const body: unknown = await response.json().catch(() => null);
			if (body === null) return { type: "invalid" };
			const result = tokenResponse.safeParse(body);
			if (!result.success)
				return { type: "transient", previousToken: "retire" };
			const seconds = result.data.expires_in;
			if (seconds === null) return { type: "invalid" };
			const tokenLifetimeMs = Math.min(seconds, 3600) * 1000;
			const expiresAt = requestedAt + tokenLifetimeMs;
			if (expiresAt <= Date.now()) return { type: "invalid" };
			return {
				type: "issued",
				token: {
					value: result.data.access_token,
					refreshAt: expiresAt - Math.min(600000, tokenLifetimeMs / 2),
					expiresAt,
				},
			};
		});
	} catch {
		return { type: "transient", previousToken: "retire" };
	}
}

interface Waiter {
	readonly purpose: "payment" | "health";
	finish(reply: TokenReply): void;
}

interface Refresh {
	readonly controller: AbortController;
	readonly waiters: Set<Waiter>;
}

function waitToRetry(delayMs: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(finish, delayMs);
		function finish() {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		}
		signal.addEventListener("abort", finish, { once: true });
	});
}

export function createTokenCache(
	host: string,
	credentials: { key: string; secret: string },
	fetcher: typeof globalThis.fetch,
) {
	let cachedToken: Token | undefined;
	let pending: Refresh | undefined;
	let nextRefreshAt = 0;

	function reuseValidToken() {
		if (cachedToken && Date.now() < cachedToken.expiresAt - EXPIRY_MARGIN_MS)
			return cachedToken;
		throw new Error("Daraja authentication failed.");
	}

	async function refresh(current: Refresh) {
		const { controller, waiters } = current;
		for (let attempt = 0; !controller.signal.aborted; attempt++) {
			const reply = await issueToken(
				host,
				credentials,
				fetcher,
				controller.signal,
			);
			if (pending !== current) return;
			if (reply.type === "issued") {
				cachedToken = reply.token;
				nextRefreshAt = 0;
			} else if (
				reply.type !== "transient" ||
				reply.previousToken === "retire"
			) {
				cachedToken = undefined;
				if (reply.type === "refused")
					nextRefreshAt = Date.now() + FAILURE_COOLDOWN_MS;
			}
			for (const waiter of waiters)
				if (waiter.purpose === "health") waiter.finish(reply);

			const retryDelay = RETRY_DELAYS_MS[attempt];
			if (reply.type === "transient" && waiters.size > 0) {
				if (retryDelay !== undefined) {
					await waitToRetry(retryDelay, controller.signal);
					continue;
				}
				nextRefreshAt = Date.now() + FAILURE_COOLDOWN_MS;
			}
			pending = undefined;
			for (const waiter of waiters) waiter.finish(reply);
			return;
		}
	}

	function join(purpose: Waiter["purpose"], signal: AbortSignal) {
		signal.throwIfAborted();
		const current = pending ?? {
			controller: new AbortController(),
			waiters: new Set<Waiter>(),
		};
		const { promise, resolve, reject } = Promise.withResolvers<TokenReply>();
		const waiter: Waiter = {
			purpose,
			finish(reply) {
				signal.removeEventListener("abort", cancel);
				current.waiters.delete(waiter);
				resolve(reply);
			},
		};
		function cancel() {
			current.waiters.delete(waiter);
			if (!current.waiters.size && pending === current) {
				pending = undefined;
				cachedToken = undefined;
				current.controller.abort();
			}
			reject(signal.reason);
		}
		current.waiters.add(waiter);
		signal.addEventListener("abort", cancel, { once: true });
		if (!pending) {
			pending = current;
			void refresh(current).catch(() => {
				if (pending !== current) return;
				pending = undefined;
				for (const caller of current.waiters)
					caller.finish({ type: "invalid" });
			});
		}
		return promise;
	}

	return {
		async checkCredentials(
			signal: AbortSignal,
		): Promise<"passed" | "failed" | "inconclusive"> {
			try {
				const reply = await join("health", signal);
				if (reply.type === "issued") return "passed";
				if (
					reply.type === "refused" &&
					(reply.status === 400 || reply.status === 401)
				)
					return "failed";
			} catch {
				return "inconclusive";
			}
			return "inconclusive";
		},
		async get(signal: AbortSignal) {
			signal.throwIfAborted();
			if (!pending) {
				if (cachedToken && Date.now() < cachedToken.refreshAt)
					return cachedToken;
				if (Date.now() < nextRefreshAt) return reuseValidToken();
			}
			const reply = await join("payment", signal);
			if (reply.type === "issued") return reply.token;
			if (reply.type === "transient") return reuseValidToken();
			throw new Error("Daraja authentication failed.");
		},
		isCurrent(token: Token) {
			return !pending && cachedToken === token;
		},
		invalidate(rejected: Token) {
			if (cachedToken === rejected) cachedToken = undefined;
		},
	};
}
