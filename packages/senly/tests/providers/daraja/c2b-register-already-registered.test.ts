import { ApiError } from "@senly/errors";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

const fetchMock = vi.fn<DarajaFetch>();

afterEach(() => {
	fetchMock.mockReset();
});

describe("C2B URL registration refused by Daraja", () => {
	test("500.003.1001 'Urls are already registered' rejects with urls_already_registered", async () => {
		const providerError = {
			status: 500,
			requestId: "req_1",
			errorCode: "500.003.1001",
			errorMessage: "Urls are already registered",
		};
		fetchMock.mockResolvedValue({
			data: null,
			error: providerError,
		});

		const error = await createDarajaClient({
			baseURL: "https://merchant.example.com/api/billing",
			fetch: fetchMock,
			settings: () => TEST_DARAJA_SETTINGS,
		})
			.registerC2BUrls({ response_type: "Completed" }, NO_CANCEL)
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) {
			throw new Error("Expected ApiError");
		}
		expect(error.errorCode).toBe("urls_already_registered");
	});
});
