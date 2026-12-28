import { ApiError } from "@senly/errors";
import { createDarajaClient } from "@senly/provider/daraja/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { NO_CANCEL, darajaClientOptions } from "@/test-support/daraja";
const fetchMock = vi.fn();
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

		const error = await createDarajaClient(darajaClientOptions(fetchMock))
			.stkQuery(
				{ checkout_request_id: "ws_CO_141120261021133708374149" },
				NO_CANCEL,
			)
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) throw new Error("expected ApiError");
		expect(error.errorCode).toBe("provider_unavailable");
		expect(error.statusCode).toBe(503);
		expect(error.context?.provider_code).toBe("500.003.02");
	});

	test("a B2C payment rejects as provider_unavailable too", async () => {
		fetchMock.mockResolvedValue(reply);

		const error = await createDarajaClient(darajaClientOptions(fetchMock))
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
