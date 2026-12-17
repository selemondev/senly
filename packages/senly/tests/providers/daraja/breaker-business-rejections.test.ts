import { afterEach, expect, test, vi } from "vitest";

import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import { callDarajaThroughBreaker } from "@/core/queue/workers/provider-calls";
import {
	createDarajaBreakers,
	shutdownBreakers,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

type MockDarajaFetchResponse = {
	data: unknown;
	error: {
		status: number;
		statusText?: string;
		errorCode?: string;
		errorMessage?: string;
	} | null;
};

const fetchMock = vi.fn<() => Promise<MockDarajaFetchResponse>>();
const fetch: DarajaFetch = () => fetchMock();

const breakers = createDarajaBreakers();

const push = (phone_number: string) =>
	callDarajaThroughBreaker(breakers, null, "collect.send", (signal) =>
		createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch,
			settings: () => TEST_DARAJA_SETTINGS,
		}).stkPush(
			{
				phone_number,
				amount: 10_000,
				account_reference: "pi_1",
			},
			{ signal },
		),
	);

afterEach(() => {
	fetchMock.mockReset();
	shutdownBreakers(breakers);
});

test("five customers' invalid phone rejections do not stop the next customer's STK push", async () => {
	fetchMock.mockResolvedValue({
		data: null,
		error: {
			status: 400,
			statusText: "Bad Request",
			errorCode: "400.002.02",
			errorMessage: "Bad Request - Invalid PhoneNumber",
		},
	});
	const rejections = await Promise.allSettled(
		Array.from({ length: 5 }, () => push("254712345678")),
	);
	expect(
		rejections.map((outcome) =>
			outcome.status === "rejected"
				? classifyProviderInitiationFailure(outcome.reason).kind
				: "accepted",
		),
	).toEqual(Array.from({ length: 5 }, () => "definitive_rejection"));

	fetchMock.mockResolvedValue({
		data: {
			ResponseCode: "0",
			MerchantRequestID: "mr_6",
			CheckoutRequestID: "ws_CO_6",
			ResponseDescription: "Success. Request accepted for processing",
			CustomerMessage: "Success. Request accepted for processing",
		},
		error: null,
	});

	await expect(push("254722000006")).resolves.toMatchObject({
		CheckoutRequestID: "ws_CO_6",
	});
});
