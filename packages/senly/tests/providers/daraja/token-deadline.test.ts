import type { RedisClient } from "@senly/redis";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NO_CANCEL } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const CALL_BUDGET_MS = 30_000;
const TOKEN_BUDGET_MS = 28_000;
const LEASE_WAIT_MS = 10_000;

const stkRequest = {
	phone_number: "254712345678",
	amount: 10_000,
	account_reference: "pi_1",
};

const loadDaraja = async () => {
	vi.resetModules();
	const token = await import("@/core/providers/daraja/constant");
	const client = await import("@/core/providers/daraja/client");
	const outcome = await import("@/core/providers/daraja/initiation-outcome");
	const http = await import("@/core/utils/fetch");
	return { token, client, outcome, http };
};

const delayedToken = (value: string, ms: number): Promise<string> => {
	const { promise, resolve } = Promise.withResolvers<string>();
	setTimeout(() => resolve(value), ms);
	return promise;
};

const settle = (promise: Promise<unknown>) =>
	promise.then(
		() => null,
		(cause: unknown) => cause,
	);

const stkAck = () =>
	Response.json({
		MerchantRequestID: "mr_1",
		CheckoutRequestID: "ws_CO_1",
		ResponseCode: "0",
		ResponseDescription: "Success",
		CustomerMessage: "Success",
	});

const isOAuth = (input: string | URL | Request) =>
	String(input).includes("/oauth/v1/generate");

const unauthorized = () =>
	Response.json(
		{
			requestId: "r1",
			errorCode: "404.001.03",
			errorMessage: "Invalid Access Token",
		},
		{ status: 401 },
	);

const initOAuth = (http: Awaited<ReturnType<typeof loadDaraja>>["http"]) =>
	http.initFetch({
		baseURL: "https://sandbox.safaricom.test",
		getToken: async () => "unused",
		invalidateToken: async () => {},
	});

const memoryStore = () => {
	const values = new Map<string, unknown>();
	return {
		values,
		get: vi.fn(async <T>(key: string): Promise<T | null> => {
			// SAFETY: in-memory test store returns whatever value was stored under key.
			return (values.get(key) ?? null) as T | null;
		}),
		set: vi.fn(async <T>(key: string, value: T) => {
			values.set(key, value);
		}),
		setIfAbsent: vi.fn(async <T>(key: string, value: T) => {
			if (values.has(key)) return false;
			values.set(key, value);
			return true;
		}),
		delIfValue: vi.fn(async <T>(key: string, value: T) => {
			if (values.get(key) !== value) return false;
			values.delete(key);
			return true;
		}),
	};
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_CONSUMER_KEY", "deadline-consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "deadline-secret");
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("a Daraja call's token budget", () => {
	test.fails("a token that resolves after 31 seconds fails the STK push without the request ever being sent", async () => {
		const { client, outcome, http } = await loadDaraja();
		const requests: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				requests.push(String(input));
				return stkAck();
			}),
		);
		const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: () => delayedToken("late-token", 31_000),
			invalidateToken: async () => {},
		});

		const failure = settle(
			client
				.createDarajaClient({ baseURL: "https://acme.test/api/billing" })
				.stkPush(stkRequest, NO_CANCEL),
		);
		await vi.advanceTimersByTimeAsync(31_000);
		const cause = await failure;

		expect(requests).toEqual([]);
		expect(cause).toBeInstanceOf(Error);
		expect(outcome.classifyProviderInitiationFailure(cause)).toEqual({
			kind: "definitive_rejection",
		});
		expect(timeoutSpy).not.toHaveBeenCalledWith(CALL_BUDGET_MS);
	});

	test("the request abort timer starts when the request is sent, after a slow token", async () => {
		const { client, http } = await loadDaraja();
		const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => stkAck()),
		);
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: () => delayedToken("slow-token", 20_000),
			invalidateToken: async () => {},
		});

		const push = client
			.createDarajaClient({ baseURL: "https://acme.test/api/billing" })
			.stkPush(stkRequest, NO_CANCEL);
		await vi.advanceTimersByTimeAsync(20_000);
		await push;

		const [firstCall] = timeoutSpy.mock.calls.filter(
			([ms]) => ms === CALL_BUDGET_MS,
		);
		expect(firstCall).toBeDefined();
	});

	test("a token fetch that fails through the default fetch is a definitive rejection and no Daraja endpoint is hit", async () => {
		const { token, client, outcome, http } = await loadDaraja();
		const requests: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				requests.push(String(input));
				return Response.json(
					{
						errorCode: "400.008.01",
						errorMessage: "Invalid Authentication passed",
					},
					{ status: 400 },
				);
			}),
		);
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: token.getToken,
			invalidateToken: token.invalidateToken,
		});

		const cause = await settle(
			client
				.createDarajaClient({ baseURL: "https://acme.test/api/billing" })
				.stkPush(stkRequest, NO_CANCEL),
		);

		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });
		expect(outcome.classifyProviderInitiationFailure(cause)).toEqual({
			kind: "definitive_rejection",
		});
		expect(requests.length).toBeGreaterThan(0);
		expect(requests.every((url) => isOAuth(url))).toBe(true);
	});
});

describe("the shared token lease", () => {
	test("a waiter whose lease holder never writes a token fails at 10 seconds and is not served from the failure cooldown", async () => {
		const { token, http } = await loadDaraja();
		initOAuth(http);
		const store = memoryStore();
		store.setIfAbsent.mockResolvedValue(false);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("the waiter must not call the token endpoint");
			}),
		);
		token.shareDarajaTokenThrough(partialFake<RedisClient>(store));

		const first = settle(token.getToken());
		await vi.advanceTimersByTimeAsync(LEASE_WAIT_MS - 1);
		let firstSettled = false;
		void first.then(() => {
			firstSettled = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(firstSettled).toBe(false);
		await vi.advanceTimersByTimeAsync(1_000);
		const cause = await first;
		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });

		const getsBefore = store.get.mock.calls.length;
		const second = token.getToken();
		let secondSettled = false;
		void second.then(
			() => {
				secondSettled = true;
			},
			() => {
				secondSettled = true;
			},
		);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(store.get.mock.calls.length).toBeGreaterThan(getsBefore);
		expect(secondSettled).toBe(false);

		const written = {
			access_token: "written-meanwhile",
			expiresAt: Date.now() + 3_600_000,
		};
		for (const key of Array.from(store.values.keys())) {
			if (key.endsWith(":token")) store.values.delete(key);
		}
		const tokenKey = store.get.mock.calls
			.map(([key]) => key)
			.find((key) => key.endsWith(":token"))!;
		store.values.set(tokenKey, written);
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(second).resolves.toBe("written-meanwhile");
	});

	test("a waiter that wins the lease late and meets a failing endpoint fails with the token failure within 28 seconds", async () => {
		const { token, http } = await loadDaraja();
		initOAuth(http);
		const store = memoryStore();
		let leaseFreeAt = Number.POSITIVE_INFINITY;
		store.setIfAbsent.mockImplementation(async <T>(key: string, value: T) => {
			if (Date.now() < leaseFreeAt) return false;
			store.values.set(key, value);
			return true;
		});
		const fetchSpy = vi.fn(
			async () => new Response("unavailable", { status: 503 }),
		);
		vi.stubGlobal("fetch", fetchSpy);
		token.shareDarajaTokenThrough(partialFake<RedisClient>(store));
		const startedAt = Date.now();
		leaseFreeAt = startedAt + 9_000;

		let settledAt: number | null = null;
		const outcome = settle(token.getToken()).then((cause) => {
			settledAt = Date.now();
			return cause;
		});
		await vi.advanceTimersByTimeAsync(60_000);
		const cause = await outcome;

		expect(fetchSpy).toHaveBeenCalled();
		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });
		expect(settledAt! - startedAt).toBeLessThanOrEqual(TOKEN_BUDGET_MS);
	});
});

describe("a Daraja call whose token budget is spent when the 401 arrives", () => {
	const send = async (respondAfterMs: number, refreshAfterMs: number) => {
		const { client, outcome, http } = await loadDaraja();
		const darajaCalls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				darajaCalls.push(String(input));
				await delayedToken("", respondAfterMs);
				return unauthorized();
			}),
		);
		let tokenCalls = 0;
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: () => {
				tokenCalls += 1;
				if (tokenCalls === 1) return Promise.resolve("rejected-token");
				return delayedToken("fresh-token", refreshAfterMs);
			},
			invalidateToken: async () => {},
		});
		const startedAt = Date.now();
		let settledAt: number | null = null;
		const failure = settle(
			client
				.createDarajaClient({ baseURL: "https://acme.test/api/billing" })
				.stkPush(stkRequest, NO_CANCEL),
		).then((cause) => {
			settledAt = Date.now();
			return cause;
		});
		await vi.advanceTimersByTimeAsync(CALL_BUDGET_MS + 5_000);
		const cause = await failure;
		return {
			cause,
			darajaCalls,
			elapsed: settledAt! - startedAt,
			classify: outcome.classifyProviderInitiationFailure,
		};
	};

	test("a fresh token that arrives after 28 seconds is not used for a second request", async () => {
		const result = await send(0, 29_000);

		expect(result.darajaCalls).toHaveLength(1);
		expect(result.cause).toMatchObject({ statusCode: 401 });
		expect(result.classify(result.cause)).toEqual({
			kind: "definitive_rejection",
		});
		expect(result.elapsed).toBeLessThan(CALL_BUDGET_MS);
	});

	test("a 401 that itself arrives after 28 seconds is not retried", async () => {
		const result = await send(28_500, 100);

		expect(result.darajaCalls).toHaveLength(1);
		expect(result.cause).toMatchObject({ statusCode: 401 });
		expect(result.classify(result.cause)).toEqual({
			kind: "definitive_rejection",
		});
		expect(result.elapsed).toBeLessThan(CALL_BUDGET_MS);
	});
});
