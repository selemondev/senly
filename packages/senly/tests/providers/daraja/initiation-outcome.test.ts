import { ApiError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ZodError } from "zod";

import { CircuitBreaker, isBreakerRefusal } from "@/core/circuit-breaker";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import { createDarajaClient } from "@/core/providers/daraja/client";
import { getToken, invalidateToken } from "@/core/providers/daraja/constant";
import {
	classifyProviderInitiationFailure,
	DARAJA_INVALID_RESPONSE_CODE,
	DARAJA_TOKEN_FETCH_FAILURE_CODE,
} from "@/core/providers/daraja/initiation-outcome";
import { initFetch } from "@/core/utils/fetch";
import type { $fetch } from "@/core/utils/fetch";
import { NO_CANCEL } from "@/test-support/daraja";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const MPESA_ERROR_CONTEXT = {
	paymentRegistry: createTestPaymentRegistry(),
	logger: { warn: () => {} },
};
const UNKNOWN = { kind: "ambiguous_transport_failure" };
const REJECTED = { kind: "definitive_rejection" };

type DarajaHttpError = {
	status?: number;
	statusText?: string;
	errorCode?: string;
	errorMessage?: string;
};

const answeredWith = (response: { data: unknown; error: unknown }) => {
	// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
	const fetch = (async () => response) as unknown as typeof $fetch;
	return createDarajaClient({
		baseURL: "https://acme.test/api/billing",
		fetch,
	});
};

const failureOf = (call: () => Promise<unknown>) =>
	call().then(
		() => {
			throw new Error("expected the Daraja call to reject");
		},
		(cause: unknown) => cause,
	);

const stkPushFailure = (error: DarajaHttpError) =>
	failureOf(() =>
		answeredWith({ data: null, error }).stkPush(
			{
				phone_number: "254712345678",
				amount: 10_000,
				account_reference: "pi_1",
			},
			NO_CANCEL,
		),
	);

const reversalFailure = (error: DarajaHttpError) =>
	failureOf(() =>
		answeredWith({ data: null, error }).reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10_000,
			},
			NO_CANCEL,
		),
	);

beforeEach(() => {
	vi.stubEnv("DARAJA_CONSUMER_KEY", "consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "consumer-secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
	vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "precomputed-credential");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("an STK push answered by an HTTP error", () => {
	test.each([500, 502, 503, 504])(
		"a bare HTTP %i without an error code is an unknown outcome",
		async (status) => {
			const error = await stkPushFailure({ status, statusText: "Gateway" });
			expect(error).toBeInstanceOf(ApiError);
			expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
		},
	);

	test("an error with neither status nor error code is an unknown outcome", async () => {
		const error = await stkPushFailure({});
		expect(error).toBeInstanceOf(ApiError);
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test("a blank error code on HTTP 503 is an unknown outcome", async () => {
		const error = await stkPushFailure({
			status: 503,
			errorCode: "   ",
			errorMessage: "Service Unavailable",
		});
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test("500.003.1001 Internal Server Error is an unknown outcome", async () => {
		const error = await stkPushFailure({
			status: 500,
			errorCode: "500.003.1001",
			errorMessage: "Internal Server Error",
		});
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test("an undocumented dotted 5xx code is an unknown outcome", async () => {
		const error = await stkPushFailure({
			status: 503,
			errorCode: "503.001.01",
			errorMessage: "Service Unavailable",
		});
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test.each([
		[
			"500.001.1001",
			"Unable to lock subscriber, a transaction is already in process for the current subscriber",
		],
		["500.001.1001", "Wrong credentials"],
		["500.001.1001", "Merchant does not exist"],
		["500.003.02", "System is busy. Please try again in few minutes."],
		["500.003.02", "Spike Arrest Violation"],
		["500.003.03", "Quota Violation"],
	])(
		"HTTP 500 %s (%s) is a definitive rejection",
		async (errorCode, errorMessage) => {
			const error = await stkPushFailure({
				status: 500,
				errorCode,
				errorMessage,
			});
			expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
		},
	);

	test.each([
		[400, "400.002.02", "Bad Request - Invalid PhoneNumber"],
		[400, "400.002.05", "Invalid Request Payload"],
		[400, "400.003.01", "Invalid Access Token"],
		[400, "400.003.02", "Bad Request"],
		[404, "404.001.03", "Invalid Access Token"],
		[404, "404.001.01", "Resource not found"],
		[404, "404.001.04", "Invalid Authentication Header"],
		[405, "405.001", "Method Not Allowed"],
	])(
		"HTTP %i %s is a definitive rejection",
		async (status, errorCode, errorMessage) => {
			const error = await stkPushFailure({ status, errorCode, errorMessage });
			expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
		},
	);

	test.each([400, 401, 404, 429])(
		"a bare HTTP %i without an error code is a definitive rejection",
		async (status) => {
			const error = await stkPushFailure({ status, statusText: "Client" });
			expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
		},
	);

	test("a non-zero ResponseCode Senly does not map is a definitive rejection", async () => {
		const error = await failureOf(() =>
			answeredWith({
				data: { ResponseCode: "21", ResponseDescription: "Rejected" },
				error: null,
			}).stkPush(
				{
					phone_number: "254712345678",
					amount: 10_000,
					account_reference: "pi_1",
				},
				NO_CANCEL,
			),
		);
		expect(error).toBeInstanceOf(ApiError);
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});
});

describe("a reversal request answered by an HTTP error", () => {
	test.each([
		[500, "500.003.1001"],
		[502, undefined],
		[503, undefined],
		[504, undefined],
	])("HTTP %i (%s) is an unknown outcome", async (status, errorCode) => {
		const error = await reversalFailure({
			status,
			errorCode,
			errorMessage: "Internal Server Error",
		});
		expect(error).toBeInstanceOf(ApiError);
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test.each([
		[500, "500.001.1001"],
		[500, "500.003.02"],
		[500, "500.003.03"],
		[404, "404.001.03"],
		[400, "400.002.02"],
	])("HTTP %i %s is a definitive rejection", async (status, errorCode) => {
		const error = await reversalFailure({
			status,
			errorCode,
			errorMessage: "Rejected",
		});
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});
});

describe("a failure raised outside a Daraja error body", () => {
	test.each([
		["a socket hang-up", new TypeError("socket hang up")],
		["a breaker timeout", new Error("Timed out after 30000ms")],
		["a thrown string", "ECONNRESET"],
		["undefined", undefined],
		["null", null],
	])("%s is an unknown outcome", (_, cause) => {
		expect(classifyProviderInitiationFailure(cause)).toEqual(UNKNOWN);
	});

	test("an unreadable Daraja response is an unknown outcome", () => {
		const error = new ApiError(
			"Daraja sent an unreadable response.",
			DARAJA_INVALID_RESPONSE_CODE,
			502,
		);
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test("an ApiError with status 500, no provider code and a code other than the token failure is an unknown outcome", () => {
		const error = new ApiError("Upstream failed", "UPSTREAM", 500);
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test.each([400, 402, 409, 451] as const)(
		"an ApiError with status %i and no provider code is a definitive rejection",
		(status) => {
			const error = new ApiError("Rejected", "REJECTED", status);
			expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
		},
	);
});

describe("a failure raised before the request is sent", () => {
	const tokenRejected = () => {
		const requested: string[] = [];
		vi.stubEnv("DARAJA_CONSUMER_KEY", "consumer-key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "wrong-secret");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				requested.push(String(input instanceof Request ? input.url : input));
				return Response.json(
					{ errorCode: "400.008.01", errorMessage: "Invalid Authentication" },
					{ status: 401 },
				);
			}),
		);
		initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken,
			invalidateToken,
		});
		return requested;
	};

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test("an STK push whose OAuth token fetch fails is a definitive rejection", async () => {
		const requested = tokenRejected();
		const error = await failureOf(() =>
			createDarajaClient({ baseURL: "https://acme.test/api/billing" }).stkPush(
				{
					phone_number: "254712345678",
					amount: 10_000,
					account_reference: "pi_1",
				},
				NO_CANCEL,
			),
		);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			errorCode: DARAJA_TOKEN_FETCH_FAILURE_CODE,
		});
		expect(requested.every((url) => url.includes("/oauth/v1/generate"))).toBe(
			true,
		);
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});

	test("a reversal whose OAuth token fetch fails is a definitive rejection", async () => {
		const requested = tokenRejected();
		const error = await failureOf(() =>
			createDarajaClient({
				baseURL: "https://acme.test/api/billing",
			}).reversalRequest(
				{ transaction_id: "OEI2AK4Q16", amount: 10_000 },
				NO_CANCEL,
			),
		);
		expect(error).toMatchObject({
			errorCode: DARAJA_TOKEN_FETCH_FAILURE_CODE,
		});
		expect(requested.some((url) => url.includes("/reversal/"))).toBe(false);
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});

	const unsentClient = () => {
		const fetch = vi.fn(async () => ({ data: null, error: { status: 500 } }));
		const client = createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
			fetch: fetch as unknown as typeof $fetch,
		});
		return { fetch, client };
	};

	test("an STK push request that fails validation is a definitive rejection", async () => {
		const { fetch, client } = unsentClient();
		const error = await failureOf(() =>
			client.stkPush(
				{
					phone_number: "254712345678",
					amount: -1,
					account_reference: "pi_1",
				},
				NO_CANCEL,
			),
		);
		expect(error).toBeInstanceOf(ZodError);
		expect(fetch).not.toHaveBeenCalled();
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});

	test("an STK push without a resolvable callback URL is a definitive rejection", async () => {
		vi.stubEnv("SENLY_URL", "");
		const fetch = vi.fn();
		const error = await failureOf(() =>
			createDarajaClient({
				// SAFETY: the stub is never called; the test asserts that.
				fetch: fetch as unknown as typeof $fetch,
			}).stkPush(
				{
					phone_number: "254712345678",
					amount: 10_000,
					account_reference: "pi_1",
				},
				NO_CANCEL,
			),
		);
		expect(error).toBeInstanceOf(Error);
		expect(fetch).not.toHaveBeenCalled();
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});

	test("a reversal without a security credential is a definitive rejection", async () => {
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "");
		vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
		const { fetch, client } = unsentClient();
		const error = await failureOf(() =>
			client.reversalRequest(
				{ transaction_id: "OEI2AK4Q16", amount: 10_000 },
				NO_CANCEL,
			),
		);
		expect(error).toBeInstanceOf(Error);
		expect(fetch).not.toHaveBeenCalled();
		expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
	});

	test.each([
		{
			code: "EOPENBREAKER",
			refuse: (breaker: CircuitBreaker) => {
				breaker.open();
			},
		},
		{
			code: "ESEMLOCKED",
			refuse: (breaker: CircuitBreaker) => {
				void breaker.fire(new Promise(() => {}));
			},
		},
		{
			code: "ESHUTDOWN",
			refuse: (breaker: CircuitBreaker) => {
				breaker.shutdown();
			},
		},
	])(
		"a call the circuit breaker refused with $code was never sent, is a definitive rejection and reads as provider unavailable",
		async ({ code, refuse }) => {
			const call = vi.fn(async () => "sent");
			const breaker = new CircuitBreaker(
				async (pending?: Promise<string>) => pending ?? call(),
				{ capacity: 1, timeout: false },
			);
			refuse(breaker);
			const error = await failureOf(() => breaker.fire());
			const at = new Date("2026-11-09T10:00:00Z");

			expect(error).toMatchObject({ code });
			expect(call).not.toHaveBeenCalled();
			expect(isBreakerRefusal(error)).toBe(true);
			expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
			expect(
				paymentErrorFromCause(
					MPESA_ERROR_CONTEXT,
					{ provider: PaymentProviders.DARAJA },
					error,
					at,
					"payment_initiation_failed",
				).code,
			).toBe("provider_unavailable");
			breaker.shutdown();
		},
	);

	test("a call the circuit breaker timed out is an unknown outcome", async () => {
		const hung = Promise.withResolvers<string>();
		const breaker = new CircuitBreaker(async () => hung.promise, {
			timeout: 5,
		});
		const error = await failureOf(() => breaker.fire());
		hung.resolve("late");
		expect(error).toMatchObject({ code: "ETIMEDOUT" });
		expect(isBreakerRefusal(error)).toBe(false);
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});

	test("a validation error raised after the request is sent stays an unknown outcome", () => {
		const error = new ZodError([]);
		expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
	});
});
