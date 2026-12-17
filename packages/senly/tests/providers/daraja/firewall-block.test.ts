import { ApiError } from "@senly/errors";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import { isFinalProviderRefusal } from "@/core/providers/daraja/initiation-outcome";
import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

type MockDarajaFetchError = {
	status: number;
	statusText?: string;
	errorCode?: string;
	errorMessage?: string;
	fault?: {
		faultstring: string;
		detail: { errorcode: string };
	};
};

const fetchMock = vi.fn<DarajaFetch>();

afterEach(() => {
	fetchMock.mockReset();
});

const query = async (error: MockDarajaFetchError): Promise<ApiError> => {
	fetchMock.mockResolvedValue({ data: null, error });
	try {
		const response = await createDarajaClient({
			baseURL: "https://merchant.example.com/api/billing",
			fetch: fetchMock,
			settings: () => TEST_DARAJA_SETTINGS,
		}).stkQuery(
			{ checkout_request_id: "ws_CO_141120261021133708374149" },
			NO_CANCEL,
		);
		throw new Error(`stkQuery resolved: ${JSON.stringify(response)}`);
	} catch (cause) {
		if (cause instanceof ApiError) return cause;
		throw cause;
	}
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
