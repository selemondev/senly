import { ApiError } from "@senly/errors";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import type { $fetch } from "@/core/utils/fetch";
import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

afterEach(() => {
	fetchMock.mockReset();
});

describe("C2B URL registration refused by Daraja", () => {
	test("500.003.1001 'Urls are already registered' rejects with urls_already_registered", async () => {
		fetchMock.mockResolvedValue({
			data: null,
			error: {
				status: 500,
				requestId: "req_1",
				errorCode: "500.003.1001",
				errorMessage: "Urls are already registered",
			},
		});

		const error = await createDarajaClient({
			baseURL: "https://merchant.example.com/api/billing",
			fetch,
			settings: () => TEST_DARAJA_SETTINGS,
		})
			.registerC2BUrls({ response_type: "Completed" }, NO_CANCEL)
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).errorCode).toBe("urls_already_registered");
	});
});
