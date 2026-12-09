import { ApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import {
	classifyProviderInitiationFailure,
	DARAJA_INVALID_RESPONSE_CODE,
} from "@/core/providers/daraja/initiation-outcome";
import type { $fetch } from "@/core/utils/fetch";
import { NO_CANCEL } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const fetchMock = vi.fn();
const fetch = partialFake<typeof $fetch>(fetchMock);

const client = () =>
	createDarajaClient({ baseURL: "https://acme.test/api/billing", fetch });

const stkPush = () =>
	client().stkPush(
		{
			amount: 100,
			phone_number: "0712345678",
			account_reference: "INV-1",
		},
		NO_CANCEL,
	);

const rejection = async <T>(call: () => Promise<T>): Promise<ApiError> => {
	try {
		await call();
	} catch (error) {
		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) {
			throw new Error("expected ApiError");
		}
		return error;
	}
	throw new Error("expected the call to reject");
};

beforeEach(() => {
	vi.stubEnv("DARAJA_CONSUMER_KEY", "consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "consumer-secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
	vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "precomputed-credential");
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

describe("Daraja STK push acknowledgement", () => {
	it.each([
		["an HTML maintenance page", "<html><body>Maintenance</body></html>"],
		["an empty body", ""],
		[
			"a JSON body without CheckoutRequestID",
			{ ResponseCode: "0", MerchantRequestID: "mr_1" },
		],
		[
			"a blank CheckoutRequestID",
			{ ResponseCode: "0", MerchantRequestID: "mr_1", CheckoutRequestID: "  " },
		],
		[
			"a JSON body without ResponseCode",
			{ MerchantRequestID: "mr_1", CheckoutRequestID: "ws_CO_1" },
		],
	])("rejects %s on a 200 as an ambiguous outcome", async (_, data) => {
		fetchMock.mockResolvedValue({ data, error: null });

		const error = await rejection(stkPush);

		expect(error.errorCode).toBe(DARAJA_INVALID_RESPONSE_CODE);
		expect(error.statusCode).toBe(502);
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "ambiguous_transport_failure",
		});
	});

	it("treats a non-zero ResponseCode on a 200 as a definitive rejection", async () => {
		fetchMock.mockResolvedValue({
			data: { ResponseCode: "1", ResponseDescription: "Rejected" },
			error: null,
		});

		const error = await rejection(stkPush);

		expect(error.errorCode).not.toBe(DARAJA_INVALID_RESPONSE_CODE);
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	it("returns the ids of an accepted push", async () => {
		fetchMock.mockResolvedValue({
			data: {
				MerchantRequestID: "mr_1",
				CheckoutRequestID: "ws_CO_1",
				ResponseCode: 0,
				ResponseDescription: "Success. Request accepted for processing",
				CustomerMessage: "Success. Request accepted for processing",
			},
			error: null,
		});

		await expect(stkPush()).resolves.toMatchObject({
			ResponseCode: "0",
			MerchantRequestID: "mr_1",
			CheckoutRequestID: "ws_CO_1",
		});
	});
});

describe("Daraja acknowledgements for other calls", () => {
	it("rejects an accepted reversal ack without OriginatorConversationID", async () => {
		fetchMock.mockResolvedValue({
			data: { ResponseCode: "0", ConversationID: "AG_1" },
			error: null,
		});

		const error = await rejection(() =>
			client().reversalRequest(
				{ transaction_id: "OEI2AK4Q16", amount: 10000 },
				NO_CANCEL,
			),
		);

		expect(error.errorCode).toBe(DARAJA_INVALID_RESPONSE_CODE);
	});

	it("rejects an HTML 200 from the STK query", async () => {
		fetchMock.mockResolvedValue({ data: "<html></html>", error: null });

		const error = await rejection(() =>
			client().stkQuery({ checkout_request_id: "ws_CO_1" }, NO_CANCEL),
		);

		expect(error.errorCode).toBe(DARAJA_INVALID_RESPONSE_CODE);
	});

	it("rejects an accepted STK query without ResultCode", async () => {
		fetchMock.mockResolvedValue({
			data: { ResponseCode: "0", CheckoutRequestID: "ws_CO_1" },
			error: null,
		});

		const error = await rejection(() =>
			client().stkQuery({ checkout_request_id: "ws_CO_1" }, NO_CANCEL),
		);

		expect(error.errorCode).toBe(DARAJA_INVALID_RESPONSE_CODE);
	});

	it("still maps an HTTP error to the Daraja error registry", async () => {
		fetchMock.mockResolvedValue({
			data: null,
			error: { status: 500, statusText: "Internal Server Error" },
		});

		const error = await rejection(() =>
			client().transactionStatusQuery(
				{ transaction_id: "OEI2AK4Q16" },
				NO_CANCEL,
			),
		);

		expect(error.errorCode).not.toBe(DARAJA_INVALID_RESPONSE_CODE);
		expect(error.statusCode).toBe(500);
	});
});

describe("Daraja error bodies", () => {
	const rejectWith = (errorCode: string, errorMessage: string) =>
		fetchMock.mockResolvedValue({
			data: null,
			error: {
				status: 400,
				statusText: "Bad Request",
				requestId: "req_1",
				errorCode,
				errorMessage,
			},
		});

	it("keeps Daraja's message and maps its code, not the HTTP status", async () => {
		rejectWith("400.003.01", "Invalid Access Token");

		const error = await rejection(stkPush);

		expect(error.errorCode).toBe("invalid_access_token");
		expect(error.message).toBe("Invalid Access Token");
		expect(error.statusCode).toBe(400);
	});

	it("reports an invalid callback URL as a bad request, not a bad phone number", async () => {
		rejectWith("400.002.02", "Bad Request - Invalid CallBackURL");

		const error = await rejection(stkPush);

		expect(error.errorCode).toBe("invalid_request_payload");
		expect(error.message).toBe("Bad Request - Invalid CallBackURL");
	});

	it("reports an invalid phone number as a bad phone number", async () => {
		rejectWith("400.002.02", "Bad Request - Invalid PhoneNumber");

		const error = await rejection(stkPush);

		expect(error.errorCode).toBe("invalid_phone_number");
	});

	const serverRejectWith = (errorMessage: string) =>
		fetchMock.mockResolvedValue({
			data: null,
			error: {
				status: 500,
				statusText: "Internal Server Error",
				errorCode: "500.001.1001",
				errorMessage,
			},
		});

	it.each(["Wrong credentials", "Merchant does not exist"])(
		"reports 500.001.1001 %s as invalid credentials with a definitive outcome",
		async (errorMessage) => {
			serverRejectWith(errorMessage);

			const stkError = await rejection(stkPush);
			const reversalError = await rejection(() =>
				client().reversalRequest(
					{ transaction_id: "OEI2AK4Q16", amount: 100 },
					NO_CANCEL,
				),
			);

			for (const error of [stkError, reversalError]) {
				expect(error.errorCode).toBe("invalid_credentials");
				expect(error.message).toBe(errorMessage);
				expect(classifyProviderInitiationFailure(error)).toEqual({
					kind: "definitive_rejection",
				});
			}
		},
	);

	it("reports 500.001.1001 for a locked subscriber as a transaction in progress", async () => {
		serverRejectWith(
			"Unable to lock subscriber, a transaction is already in process for the current subscriber",
		);

		const error = await rejection(stkPush);

		expect(error.errorCode).toBe("transaction_in_progress");
	});
});
