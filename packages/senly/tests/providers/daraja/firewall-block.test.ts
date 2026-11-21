import { ApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { isFinalProviderRefusal } from "@/core/providers/daraja/initiation-outcome";
import type { $fetch } from "@/core/utils/fetch";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

beforeEach(() => {
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

const query = async (error: Record<string, unknown>): Promise<ApiError> => {
	fetchMock.mockResolvedValue({ data: null, error });
	return createDarajaClient({
		baseURL: "https://merchant.example.com/api/billing",
		fetch,
	})
		.stkQuery({ checkout_request_id: "ws_CO_141120261021133708374149" })
		.then(
			(response) => {
				throw new Error(`stkQuery resolved: ${JSON.stringify(response)}`);
			},
			(cause: unknown) => {
				if (cause instanceof ApiError) return cause;
				throw cause;
			},
		);
};

describe("Daraja edge blocks", () => {
	test("an HTML 403 with no errorCode is a transient rate_limit_exceeded", async () => {
		const error = await query({ status: 403, statusText: "" });

		expect(error).toBeInstanceOf(ApiError);
		expect(error.errorCode).toBe("rate_limit_exceeded");
		expect(error.context?.provider_code).toBe("429");
		expect(error.context?.action).toMatch(/wait|minute/i);
		expect(isFinalProviderRefusal(error)).toBe(false);
	});

	test("the spike arrest 429 body without errorCode is rate_limit_exceeded", async () => {
		const error = await query({
			status: 429,
			statusText: "",
			fault: {
				faultstring:
					"Spike arrest violation. Allowed rate : MessageRate{messagesPerPeriod=30}",
				detail: { errorcode: "policies.ratelimit.SpikeArrestViolation" },
			},
		});

		expect(error.errorCode).toBe("rate_limit_exceeded");
	});

	test("a 403 that carries a Daraja errorCode is not read as a block", async () => {
		const error = await query({
			status: 403,
			errorCode: "404.001.03",
			errorMessage: "Invalid Access Token",
		});

		expect(error.errorCode).toBe("invalid_access_token");
	});
});
