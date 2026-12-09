import { afterEach, expect, test, vi } from "vitest";

import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import { isFinalProviderRefusal } from "@/core/providers/daraja/initiation-outcome";
import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

type MockFetchResult = {
	data: null;
	error: {
		status: number;
		statusText: string;
		errorCode: string;
		errorMessage: string;
	} | null;
};

const fetchMock =
	vi.fn<(...args: Parameters<DarajaFetch>) => Promise<MockFetchResult>>();

afterEach(() => {
	fetchMock.mockReset();
});

test.each(["Wrong credentials", "Merchant does not exist"])(
	"an STK push refused with 500.001.1001 %s is a final refusal that is not sent again",
	async (errorMessage) => {
		fetchMock.mockResolvedValue({
			data: null,
			error: {
				status: 500,
				statusText: "Internal Server Error",
				errorCode: "500.001.1001",
				errorMessage,
			},
		});

		const error = await createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch: fetchMock,
			settings: () => TEST_DARAJA_SETTINGS,
		})
			.stkPush(
				{
					phone_number: "254712345678",
					amount: 10_000,
					account_reference: "pi_1",
				},
				NO_CANCEL,
			)
			.then(
				() => null,
				(cause: unknown) => cause,
			);

		expect(error).toMatchObject({ errorCode: "invalid_credentials" });
		expect(isFinalProviderRefusal(error)).toBe(true);
	},
);
