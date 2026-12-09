import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const BASE_URL = "https://sandbox.safaricom.co.ke";

const invalidAuthentication = {
	requestId: "13414-24560566-1",
	errorCode: "400.008.01",
	errorMessage: "Invalid Authentication passed",
};

const invalidGrantType = {
	requestId: "13414-24560566-2",
	errorCode: "400.008.02",
	errorMessage: "Invalid grant type passed",
};

const internalServerError = {
	requestId: "13414-24560566-3",
	errorCode: "500.003.1001",
	errorMessage: "Internal Server Error",
};

type ErrorBody = {
	requestId: string;
	errorCode: string;
	errorMessage: string;
};

type Reply = { status: number; body: ErrorBody };

let replies: Reply[] = [];
let oauthCalls: Array<{ url: string; authorization: string | null }> = [];

const loadToken = async () => {
	vi.resetModules();
	const token = await import("@/core/providers/daraja/constant");
	const http = await import("@/core/utils/fetch");
	http.initFetch({
		baseURL: BASE_URL,
		getToken: token.getToken,
		invalidateToken: token.invalidateToken,
	});
	return token;
};

beforeEach(() => {
	replies = [];
	oauthCalls = [];
	vi.useFakeTimers();
	vi.stubEnv("DARAJA_CONSUMER_KEY", "oauth-shapes-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "oauth-shapes-secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			oauthCalls.push({
				url: request.url,
				authorization: request.headers.get("authorization"),
			});
			const reply = replies.shift();
			if (!reply) {
				return Response.json({ access_token: "recovered", expires_in: "3599" });
			}
			return Response.json(reply.body, { status: reply.status });
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const settle = async (pending: Promise<string>) => {
	const outcome = pending.then(
		(value) => ({ value }),
		(error: Error & { errorCode?: string }) => ({ error }),
	);
	await vi.runAllTimersAsync();
	return outcome;
};

describe("Daraja OAuth with the error bodies Safaricom sends", () => {
	test.each([
		["400.008.01", invalidAuthentication],
		["400.008.02", invalidGrantType],
	])(
		"a 400 %s refusal is a token failure after one request and is not retried",
		async (_, body) => {
			replies = [{ status: 400, body }];
			const token = await loadToken();

			const outcome = await settle(token.getToken());

			expect(outcome).toMatchObject({
				error: { errorCode: "[TOKEN_FETCH_FAILURE]" },
			});
			expect(oauthCalls).toHaveLength(1);
			expect(oauthCalls[0]?.url).toContain("/oauth/v1/generate");
			expect(oauthCalls[0]?.authorization).toMatch(/^Basic /);
		},
	);

	test("a 500.003.1001 Internal Server Error is retried after 1 second and the token that follows is used", async () => {
		replies = [{ status: 500, body: internalServerError }];
		const token = await loadToken();

		const pending = token.getToken();
		await vi.advanceTimersByTimeAsync(0);
		expect(oauthCalls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(999);
		expect(oauthCalls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);

		await expect(pending).resolves.toBe("recovered");
		expect(oauthCalls).toHaveLength(2);
	});

	test("a 429 spike arrest is retried and a 200 whose body is an error with no access_token is retried too", async () => {
		replies = [
			{
				status: 429,
				body: {
					requestId: "13414-24560566-4",
					errorCode: "429.001.01",
					errorMessage: "Spike arrest violation",
				},
			},
			{ status: 200, body: internalServerError },
		];
		const token = await loadToken();

		const outcome = await settle(token.getToken());

		expect(outcome).toEqual({ value: "recovered" });
		expect(oauthCalls).toHaveLength(3);
	});

	test("after a refused token request no request is sent for 30 seconds and a new one is sent after", async () => {
		replies = [{ status: 400, body: invalidAuthentication }];
		const token = await loadToken();
		await settle(token.getToken());

		const during = await settle(token.getToken());
		expect(during).toMatchObject({
			error: { errorCode: "[TOKEN_FETCH_FAILURE]" },
		});
		expect(oauthCalls).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(30_000);
		await expect(token.getToken()).resolves.toBe("recovered");
		expect(oauthCalls).toHaveLength(2);
	});
});
