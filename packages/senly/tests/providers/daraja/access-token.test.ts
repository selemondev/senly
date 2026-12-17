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
let issuedToken = "tok";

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
				return jsonResponse({ access_token: issuedToken, expires_in: "3599" });
			}
			return new Response("upstream error", { status: reply });
		}),
	);
};

const loadModules = async () => {
	const { getToken, invalidateToken } =
		await import("@/core/providers/daraja/constant");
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
		invalidateToken,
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
	process.env.DARAJA_BUSINESS_SHORT_CODE = "174379";
	process.env.DARAJA_PASS_KEY = "pass-key";
	stubFetch();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	oauthReplies = [];
	oauthFallback = "token";
	issuedToken = "tok";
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

			const failed = getToken().then(
				() => null,
				(cause: unknown) => cause,
			);
			await vi.runAllTimersAsync();
			expect(await failed).toMatchObject({
				message: expect.stringMatching(/ACCESS TOKEN FETCH REQUEST FAILURE/),
			});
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

			const failed = getToken().then(
				() => null,
				(cause: unknown) => cause,
			);
			await vi.runAllTimersAsync();
			expect(await failed).toMatchObject({
				message: expect.stringMatching(/ACCESS TOKEN FETCH REQUEST FAILURE/),
			});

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

			const failed = getToken().then(
				() => null,
				(cause: unknown) => cause,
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
			expect(await failed).toMatchObject({
				message: expect.stringMatching(/ACCESS TOKEN FETCH REQUEST FAILURE/),
			});
			await vi.runAllTimersAsync();
			expect(oauthRequests()).toHaveLength(4);
		},
	);
});

describe("Daraja access token refresh failure", () => {
	const TOKEN_TTL = 60 * 60 * 1000;
	const REFRESH_WINDOW_START = 50 * 60 * 1000;

	const tokenInRefreshWindow = async () => {
		const { getToken } = await loadModules();
		vi.useFakeTimers();
		issuedToken = "tok1";
		await expect(getToken()).resolves.toBe("tok1");
		await vi.advanceTimersByTimeAsync(REFRESH_WINDOW_START + 60_000);
		oauthFallback = 503;
		return getToken;
	};

	const settle = async (pending: Promise<string>) => {
		const outcome = pending.then(
			(value) => ({ value }),
			(error: Error) => ({ error }),
		);
		await vi.runAllTimersAsync();
		return outcome;
	};

	const refreshFailedWithCachedToken = async () => {
		const getToken = await tokenInRefreshWindow();
		await expect(settle(getToken())).resolves.toEqual({ value: "tok1" });
		return getToken;
	};

	it(
		"keeps the valid cached token when the refresh fails",
		{
			timeout: 2000,
		},
		async () => {
			const getToken = await tokenInRefreshWindow();

			await expect(settle(getToken())).resolves.toEqual({ value: "tok1" });
			expect(oauthRequests()).toHaveLength(5);
		},
	);

	it(
		"gives concurrent callers the cached token when the refresh fails",
		{
			timeout: 2000,
		},
		async () => {
			const getToken = await tokenInRefreshWindow();

			const both = settle(Promise.all([getToken(), getToken()]).then(String));

			await expect(both).resolves.toEqual({ value: "tok1,tok1" });
			expect(oauthRequests()).toHaveLength(5);
		},
	);

	it(
		"returns the cached token without a request during the cooldown",
		{
			timeout: 2000,
		},
		async () => {
			const getToken = await refreshFailedWithCachedToken();

			await vi.advanceTimersByTimeAsync(29_000);

			await expect(getToken()).resolves.toBe("tok1");
			expect(oauthRequests()).toHaveLength(5);
		},
	);

	it(
		"rejects once the cached token has expired and the refresh fails",
		{
			timeout: 2000,
		},
		async () => {
			const getToken = await refreshFailedWithCachedToken();

			await vi.advanceTimersByTimeAsync(TOKEN_TTL - REFRESH_WINDOW_START);

			const outcome = await settle(getToken());
			expect(outcome).toMatchObject({
				error: { errorCode: "[TOKEN_FETCH_FAILURE]" },
			});
			expect(oauthRequests()).toHaveLength(9);
		},
	);

	it(
		"rejects when the refresh fails in the cached token's last minute",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			issuedToken = "tok1";
			await expect(getToken()).resolves.toBe("tok1");
			await vi.advanceTimersByTimeAsync(TOKEN_TTL - 30_000);
			oauthFallback = 503;

			const outcome = await settle(getToken());
			expect(outcome).toMatchObject({
				error: { errorCode: "[TOKEN_FETCH_FAILURE]" },
			});
			expect(oauthRequests()).toHaveLength(5);
		},
	);

	it(
		"replaces the cached token once the endpoint recovers",
		{
			timeout: 2000,
		},
		async () => {
			const getToken = await refreshFailedWithCachedToken();

			await vi.advanceTimersByTimeAsync(30_000);
			oauthFallback = "token";
			issuedToken = "tok2";

			await expect(getToken()).resolves.toBe("tok2");
			expect(oauthRequests()).toHaveLength(6);
		},
	);
});
