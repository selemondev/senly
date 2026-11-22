import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import { callDarajaThroughBreaker } from "@/core/queue/workers/worker";
import type { $fetch } from "@/core/utils/fetch";
import {
	createDarajaBreakers,
	DARAJA_BREAKER_RESET_MS,
	shutdownBreakers,
} from "@/test-support/daraja";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

let breakers = createDarajaBreakers();

const push = (customer: number) =>
	callDarajaThroughBreaker(breakers, null, "collect.send", () =>
		createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch,
		}).stkPush({
			phone_number: `2547220000${String(customer).padStart(2, "0")}`,
			amount: 10_000,
			account_reference: `pi_${customer}`,
		}),
	);

const refuse = (status: number, body: Record<string, string>) => ({
	data: null,
	error: { status, statusText: "refused", ...body },
});

const accepted = {
	data: {
		ResponseCode: "0",
		MerchantRequestID: "29115-34620561-1",
		CheckoutRequestID: "ws_CO_191220191020363925",
		ResponseDescription: "Success. Request accepted for processing",
		CustomerMessage: "Success. Request accepted for processing",
	},
	error: null,
};

const settle = (call: Promise<unknown>) =>
	call.then(
		() => null,
		(cause: unknown) => cause,
	);

const failFive = async () => {
	const outcomes = [];
	for (let customer = 1; customer <= 5; customer += 1) {
		outcomes.push(await settle(push(customer)));
	}
	return outcomes;
};

beforeEach(() => {
	breakers = createDarajaBreakers();
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	fetchMock.mockReset();
	shutdownBreakers(breakers);
});

describe("the Daraja breaker with the error bodies Safaricom sends", () => {
	test("five customers refused with 500.001.1001 because a prompt is already open do not stop the next customer's push", async () => {
		fetchMock.mockResolvedValue(
			refuse(500, {
				requestId: "11728-2929992-1",
				errorCode: "500.001.1001",
				errorMessage:
					"Unable to lock subscriber, a transaction is already in process for the current subscriber",
			}),
		);
		const outcomes = await failFive();
		expect(
			outcomes.map((cause) => classifyProviderInitiationFailure(cause).kind),
		).toEqual(Array.from({ length: 5 }, () => "definitive_rejection"));

		fetchMock.mockResolvedValue(accepted);

		await expect(push(6)).resolves.toMatchObject({
			CheckoutRequestID: "ws_CO_191220191020363925",
		});
	});

	test.each([
		["500.003.1001", "Internal Server Error", 500],
		["500.003.02", "System is busy.", 500],
		["500.003.03", "Quota Violation", 500],
	])(
		"five %s (%s) refusals open the breaker and the sixth push is refused without reaching Daraja",
		async (errorCode, errorMessage, status) => {
			fetchMock.mockResolvedValue(
				refuse(status, {
					requestId: "11728-2929992-1",
					errorCode,
					errorMessage,
				}),
			);
			await failFive();
			expect(fetchMock).toHaveBeenCalledTimes(5);

			const sixth = await settle(push(6));

			expect(sixth).toMatchObject({ code: "EOPENBREAKER" });
			expect(classifyProviderInitiationFailure(sixth)).toEqual({
				kind: "definitive_rejection",
			});
			expect(fetchMock).toHaveBeenCalledTimes(5);
		},
	);

	test("five HTTP 503 answers with no body open the breaker", async () => {
		fetchMock.mockResolvedValue(refuse(503, {}));
		await failFive();

		expect(await settle(push(6))).toMatchObject({ code: "EOPENBREAKER" });
	});

	test.each([
		["Bad Request - Invalid Amount"],
		["Bad Request - Invalid Account Reference"],
		["Bad Request - Invalid CallBackURL"],
	])(
		"five customers refused with 400.002.02 %s do not open the breaker",
		async (errorMessage) => {
			fetchMock.mockResolvedValue(
				refuse(400, {
					requestId: "11728-2929992-1",
					errorCode: "400.002.02",
					errorMessage,
				}),
			);
			await failFive();
			fetchMock.mockResolvedValue(accepted);

			await expect(push(6)).resolves.toMatchObject({
				MerchantRequestID: "29115-34620561-1",
			});
		},
	);

	test("an open breaker sends one probe after 30 seconds and closes when Daraja answers", async () => {
		vi.useFakeTimers();
		fetchMock.mockResolvedValue(
			refuse(500, {
				requestId: "11728-2929992-1",
				errorCode: "500.003.1001",
				errorMessage: "Internal Server Error",
			}),
		);
		await failFive();
		expect(await settle(push(6))).toMatchObject({ code: "EOPENBREAKER" });

		await vi.advanceTimersByTimeAsync(DARAJA_BREAKER_RESET_MS);
		fetchMock.mockResolvedValue(accepted);
		const probe = await push(7);
		const after = await push(8);

		expect(probe).toMatchObject({
			CheckoutRequestID: "ws_CO_191220191020363925",
		});
		expect(after).toMatchObject({
			CheckoutRequestID: "ws_CO_191220191020363925",
		});
		expect(fetchMock).toHaveBeenCalledTimes(7);
	});
});
