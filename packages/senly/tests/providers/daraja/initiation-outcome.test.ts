import { ApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import {
	classifyProviderInitiationFailure,
	DARAJA_INVALID_RESPONSE_CODE,
} from "@/core/providers/daraja/initiation-outcome";
import type { $fetch } from "@/core/utils/fetch";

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
		answeredWith({ data: null, error }).stkPush({
			phone_number: "254712345678",
			amount: 10_000,
			account_reference: "pi_1",
		}),
	);

const reversalFailure = (error: DarajaHttpError) =>
	failureOf(() =>
		answeredWith({ data: null, error }).reversalRequest({
			transaction_id: "OEI2AK4Q16",
			amount: 10_000,
		}),
	);

beforeEach(() => {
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
			}).stkPush({
				phone_number: "254712345678",
				amount: 10_000,
				account_reference: "pi_1",
			}),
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

	test.each([500, 502, 503, 504] as const)(
		"an ApiError with status %i and no provider code is an unknown outcome",
		(status) => {
			const error = new ApiError("Upstream failed", "UPSTREAM", status);
			expect(classifyProviderInitiationFailure(error)).toEqual(UNKNOWN);
		},
	);

	test.each([400, 402, 409, 499] as const)(
		"an ApiError with status %i and no provider code is a definitive rejection",
		(status) => {
			const error = new ApiError("Rejected", "REJECTED", status);
			expect(classifyProviderInitiationFailure(error)).toEqual(REJECTED);
		},
	);
});
