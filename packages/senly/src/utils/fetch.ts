import { createFetch } from "@better-fetch/fetch";
import * as z from "zod";

import { realClock } from "@/core/context/clock";

type FetchClient = ReturnType<typeof createFetch>;

let _baseFetch: FetchClient | null = null;
let _tokenFetch: FetchClient | null = null;

const TOKEN_REJECTED_CODES: ReadonlySet<string> = new Set([
	"400.003.01",
	"401.002.01",
	"404.001.03",
]);

const errorCodeBodySchema = z.object({ errorCode: z.string() });

const callDeadlineSchema = z.object({ callDeadline: z.number() });

const tokenRejected = async (response: Response): Promise<boolean> => {
	if (response.status === 401) return true;
	if (response.status !== 400 && response.status !== 404) return false;
	const body = await response
		.clone()
		.json()
		.catch(() => null);
	const parsed = errorCodeBodySchema.safeParse(body);
	return parsed.success && TOKEN_REJECTED_CODES.has(parsed.data.errorCode);
};

const tokenBefore = async (
	getToken: () => Promise<string>,
	deadline: number,
): Promise<string | null> => {
	const remaining = deadline - realClock.now().getTime();
	if (remaining <= 0) return null;
	const expired = Promise.withResolvers<null>();
	const timer = setTimeout(() => expired.resolve(null), remaining);
	try {
		return await Promise.race([getToken(), expired.promise]);
	} finally {
		clearTimeout(timer);
	}
};

const BEARER = /^Bearer (.+)$/;

export const initFetch = (config: {
	baseURL: string;
	getToken: () => Promise<string>;
	invalidateToken: (rejected: string) => Promise<void>;
}) => {
	_baseFetch = createFetch({
		baseURL: config.baseURL,
		headers: {
			"Content-Type": "application/json",
		},
		auth: {
			type: "Bearer",
			token: config.getToken,
		},
		onResponse: async ({ response, request }) => {
			if (!(await tokenRejected(response))) return;
			const headers = new Headers(request.headers);
			const rejected = BEARER.exec(headers.get("Authorization") ?? "")?.[1];
			if (rejected === undefined) return;
			await config.invalidateToken(rejected);
			const deadline = callDeadlineSchema.safeParse(request);
			const token = deadline.success
				? await tokenBefore(config.getToken, deadline.data.callDeadline)
				: await config.getToken();
			if (token === null) return;
			headers.set("Authorization", `Bearer ${token}`);
			return fetch(request.url, { ...request, headers });
		},
	});
	_tokenFetch = createFetch({ baseURL: config.baseURL });
};

const lazyClient = (
	name: string,
	getClient: () => FetchClient | null,
): FetchClient => {
	const forward = (...args: Parameters<FetchClient>) => {
		const client = getClient();
		if (!client)
			throw new Error(`${name} not initialized. Call initFetch() first.`);
		return client(...args);
	};
	// SAFETY: forward passes its arguments to the initialized client unchanged, so it shares the client's generic signature.
	return forward as FetchClient;
};

export const $fetch = lazyClient("$fetch", () => _baseFetch);

export const $tokenFetch = lazyClient("$tokenFetch", () => _tokenFetch);
