import { ApiError } from "@senly/errors";
import { beforeEach, afterEach, describe, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import type { $fetch } from "@/core/utils/fetch";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

beforeEach(() => {
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
	vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "precomputed-credential");
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

describe("500.002.1001 with a service-unavailable message", () => {
	const reply = {
		data: null,
		error: {
			status: 500,
			requestId: "",
			errorCode: "500.002.1001",
			errorMessage:
				"Service is temporarily unavailable. Please try again later",
		},
	};

	test("an STK Query rejects as a retryable provider_unavailable, not a duplicate", async () => {
		fetchMock.mockResolvedValue(reply);

		const error = await createDarajaClient({
			baseURL: "https://merchant.example.com/api/billing",
			fetch,
		})
			.stkQuery({ checkout_request_id: "ws_CO_141120261021133708374149" })
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).errorCode).toBe("provider_unavailable");
		expect((error as ApiError).statusCode).toBe(503);
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	test("a B2C payment rejects as provider_unavailable too", async () => {
		fetchMock.mockResolvedValue(reply);

		const error = await createDarajaClient({
			baseURL: "https://merchant.example.com/api/billing",
			fetch,
		})
			.b2cPayment({
				originator_conversation_id: "a".repeat(36),
				amount: 1000,
				phone_number: "254708374149",
				command_id: "BusinessPayment",
				remarks: "test",
				result_url: "https://merchant.example.com/r",
				timeout_url: "https://merchant.example.com/t",
			})
			.catch((cause: unknown) => cause);

		expect((error as ApiError).errorCode).toBe("provider_unavailable");
	});
});
