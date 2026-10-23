import { Buffer } from "node:buffer";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE_URL = "https://sandbox.safaricom.co.ke";
const MAX_GET_TOKEN_CALLS = 5;

type Recorded = { url: string; authorization: string | null };
type OauthReply =
	| "token"
	| "missing-token"
	| "network-error"
	| "hang"
	| 401
	| 503;

const originalEnvironment = { ...process.env };
let requests: Recorded[] = [];
let oauthReplies: OauthReply[] = [];
let oauthFallback: OauthReply = "token";

const jsonResponse = (body: Record<string, string | boolean>) =>
	new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});

const stubFetch = () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			requests.push({
				url: request.url,
				authorization: request.headers.get("authorization"),
			});
			if (!request.url.includes("/oauth/v1/generate")) {
				return jsonResponse({ ok: true });
			}
			const reply = oauthReplies.shift() ?? oauthFallback;
			if (reply === "network-error") throw new TypeError("fetch failed");
			if (reply === "hang") {
				const hung = Promise.withResolvers<Response>();
				init?.signal?.addEventListener("abort", () =>
					hung.reject(init.signal?.reason),
				);
				return hung.promise;
			}
			if (reply === "missing-token")
				return jsonResponse({ expires_in: "3599" });
			if (reply === "token") {
				return jsonResponse({ access_token: "tok", expires_in: "3599" });
			}
			return new Response("upstream error", { status: reply });
		}),
	);
};

// The token cache and in-flight guard live at module scope, so each test loads fresh modules.
const loadModules = async () => {
	const { getToken } = await import("@/core/providers/daraja/constant");
	const { $fetch, initFetch } = await import("@/core/utils/fetch");
	let calls = 0;
	initFetch({
		baseURL: BASE_URL,
		getToken: () => {
			calls += 1;
			if (calls > MAX_GET_TOKEN_CALLS) {
				return Promise.reject(new Error("getToken re-entered recursively"));
			}
			return getToken();
		},
	});
	return { getToken, $fetch };
};

const oauthRequests = () =>
	requests.filter((request) => request.url.includes("/oauth/v1/generate"));

beforeEach(() => {
	vi.resetModules();
	requests = [];
	process.env.DARAJA_CONSUMER_KEY = "key";
	process.env.DARAJA_CONSUMER_SECRET = "secret";
	stubFetch();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	oauthReplies = [];
	oauthFallback = "token";
	for (const key of Object.keys(process.env)) {
		if (!(key in originalEnvironment)) delete process.env[key];
	}
	Object.assign(process.env, originalEnvironment);
});

describe("Daraja access token", () => {
	it(
		"requests the token once with Basic credentials and no Bearer header",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();

			await expect(getToken()).resolves.toBe("tok");

			const oauth = oauthRequests();
			expect(oauth).toHaveLength(1);
			expect(oauth[0]?.url).toBe(
				`${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
			);
			expect(oauth[0]?.authorization).toBe(
				`Basic ${Buffer.from("key:secret").toString("base64")}`,
			);
		},
	);

	it(
		"shares one token request between concurrent callers",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();

			const tokens = await Promise.all([getToken(), getToken()]);

			expect(tokens).toEqual(["tok", "tok"]);
			expect(oauthRequests()).toHaveLength(1);
		},
	);

	it(
		"sends the cached token as a Bearer header on other requests",
		{
			timeout: 2000,
		},
		async () => {
			const { $fetch } = await loadModules();

			await $fetch("/mpesa/stkpush/v1/processrequest", { method: "POST" });

			const other = requests.filter((request) =>
				request.url.includes("/mpesa/stkpush/v1/processrequest"),
			);
			expect(other).toHaveLength(1);
			expect(other[0]?.authorization).toBe("Bearer tok");
			expect(oauthRequests()).toHaveLength(1);
		},
	);

	it(
		"requests a new token once the 30-second failure cooldown ends",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthFallback = 503;

			const failed = expect(getToken()).rejects.toThrow(
				/ACCESS TOKEN FETCH REQUEST FAILURE/,
			);
			await vi.runAllTimersAsync();
			await failed;
			expect(oauthRequests()).toHaveLength(4);

			oauthFallback = "token";
			await vi.advanceTimersByTimeAsync(30_000);
			await expect(getToken()).resolves.toBe("tok");
			expect(oauthRequests()).toHaveLength(5);
		},
	);

	it(
		"rejects without a request during the failure cooldown",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthFallback = 503;

			const failed = expect(getToken()).rejects.toThrow(
				/ACCESS TOKEN FETCH REQUEST FAILURE/,
			);
			await vi.runAllTimersAsync();
			await failed;

			oauthFallback = "token";
			await vi.advanceTimersByTimeAsync(29_999);
			await expect(getToken()).rejects.toMatchObject({
				errorCode: "[TOKEN_FETCH_FAILURE]",
			});
			expect(oauthRequests()).toHaveLength(4);
		},
	);

	it(
		"aborts a request after 5 seconds and retries it",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthReplies = ["hang"];

			const token = getToken();
			await vi.advanceTimersByTimeAsync(4999);
			expect(oauthRequests()).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(1);
			await vi.advanceTimersByTimeAsync(1000);

			expect(oauthRequests()).toHaveLength(2);
			await expect(token).resolves.toBe("tok");
		},
	);

	it.each<{ replies: OauthReply[]; requestCount: number }>([
		{ replies: [503, 503], requestCount: 3 },
		{ replies: ["network-error"], requestCount: 2 },
		{ replies: ["missing-token"], requestCount: 2 },
	])(
		"retries after $replies and resolves on request $requestCount",
		{ timeout: 2000 },
		async ({ replies, requestCount }) => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthReplies = [...replies];

			const token = getToken();
			await vi.runAllTimersAsync();

			await expect(token).resolves.toBe("tok");
			expect(oauthRequests()).toHaveLength(requestCount);
		},
	);

	it(
		"does not retry a 401",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthFallback = 401;

			const failed = expect(getToken()).rejects.toMatchObject({
				errorCode: "[TOKEN_FETCH_FAILURE]",
			});
			await vi.runAllTimersAsync();
			await failed;
			expect(oauthRequests()).toHaveLength(1);
		},
	);

	it(
		"rejects after 4 requests spaced 1, 2 and 4 seconds apart",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthFallback = 503;

			const failed = expect(getToken()).rejects.toThrow(
				/ACCESS TOKEN FETCH REQUEST FAILURE/,
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(oauthRequests()).toHaveLength(1);
			for (const [requestCount, delay] of [
				[2, 1000],
				[3, 2000],
				[4, 4000],
			] as const) {
				await vi.advanceTimersByTimeAsync(delay - 1);
				expect(oauthRequests()).toHaveLength(requestCount - 1);
				await vi.advanceTimersByTimeAsync(1);
				expect(oauthRequests()).toHaveLength(requestCount);
			}
			await failed;
			await vi.runAllTimersAsync();
			expect(oauthRequests()).toHaveLength(4);
		},
	);
});
