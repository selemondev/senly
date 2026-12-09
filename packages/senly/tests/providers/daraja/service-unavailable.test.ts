import { ApiError } from "@senly/errors";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

const fetchMock = vi.fn<DarajaFetch>();
const fetch: DarajaFetch = fetchMock;

afterEach(() => {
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
			settings: () => TEST_DARAJA_SETTINGS,
		})
			.stkQuery(
				{ checkout_request_id: "ws_CO_141120261021133708374149" },
				NO_CANCEL,
			)
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) throw new Error("expected ApiError");
		expect(error.errorCode).toBe("provider_unavailable");
		expect(error.statusCode).toBe(503);
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	test("a B2C payment rejects as provider_unavailable too", async () => {
		fetchMock.mockResolvedValue(reply);

		const error = await createDarajaClient({
			baseURL: "https://merchant.example.com/api/billing",
			fetch,
			settings: () => TEST_DARAJA_SETTINGS,
		})
			.b2cPayment(
				{
					originator_conversation_id: "a".repeat(36),
					amount: 1000,
					phone_number: "254708374149",
					command_id: "BusinessPayment",
					remarks: "test",
					result_url: "https://merchant.example.com/r",
					timeout_url: "https://merchant.example.com/t",
				},
				NO_CANCEL,
			)
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) throw new Error("expected ApiError");
		expect(error.errorCode).toBe("provider_unavailable");
	});
});
