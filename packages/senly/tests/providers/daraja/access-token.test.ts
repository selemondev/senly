import { Buffer } from "node:buffer";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE_URL = "https://sandbox.safaricom.co.ke";
const MAX_GET_TOKEN_CALLS = 5;

type Recorded = { url: string; authorization: string | null };

const originalEnvironment = { ...process.env };
let requests: Recorded[] = [];
let oauthUnavailable = false;

const stubFetch = () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			requests.push({
				url: request.url,
				authorization: request.headers.get("authorization"),
			});
			const isOauth = request.url.includes("/oauth/v1/generate");
			if (isOauth && oauthUnavailable) {
				return new Response("Service Unavailable", { status: 503 });
			}
			const body = isOauth
				? { access_token: "tok", expires_in: "3599" }
				: { ok: true };
			return new Response(JSON.stringify(body), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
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
	oauthUnavailable = false;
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
		"requests a new token after a failed token request",
		{
			timeout: 2000,
		},
		async () => {
			const { getToken } = await loadModules();
			vi.useFakeTimers();
			oauthUnavailable = true;

			const failed = expect(getToken()).rejects.toThrow(
				/ACCESS TOKEN FETCH REQUEST FAILURE/,
			);
			await vi.runAllTimersAsync();
			await failed;
			const failedAttempts = oauthRequests().length;
			expect(failedAttempts).toBeGreaterThanOrEqual(1);

			oauthUnavailable = false;
			await expect(getToken()).resolves.toBe("tok");
			expect(oauthRequests()).toHaveLength(failedAttempts + 1);
		},
	);
});
