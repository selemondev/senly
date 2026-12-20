import {
	ApiError,
	MPESA_ERROR_SOURCE,
	providerPaymentError,
} from "@senly/errors";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import {
	parseB2CResult,
	parseTransactionStatusResultBody,
} from "@/core/providers/daraja/contracts";
import {
	classifyProviderInitiationFailure,
	isFinalProviderRefusal,
	isRequestNotSent,
} from "@/core/providers/daraja/initiation-outcome";
import {
	findIssuedRequest,
	issueB2CPayment,
	issuedRequestKey,
} from "@/core/providers/daraja/issued-requests";
import {
	darajaCallbackOutcome,
	processDarajaCallback,
} from "@/core/providers/daraja/process";
import type { B2CPaymentRequest } from "@/core/providers/daraja/types";
import type { $fetch } from "@/core/utils/fetch";
import { NO_CANCEL } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

interface SentB2CBody {
	OriginatorConversationID?: string;
	InitiatorName?: string;
	SecurityCredential?: string;
	CommandID?: string;
	Amount?: number;
	PartyA?: string;
	PartyB?: string;
	Remarks?: string;
	QueueTimeOutURL?: string;
	ResultURL?: string;
	Occasion?: string;
}

const fetchMock = vi.fn();
const fetch = partialFake<typeof $fetch>(fetchMock);

const client = () =>
	createDarajaClient({ baseURL: "https://acme.test/api/billing", fetch });

const ack = {
	OriginatorConversationID: "oc-payout-1",
	ConversationID: "AG_20191219_00005797af5d7d75f652",
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
};

const request = {
	originator_conversation_id: "oc-payout-1",
	phone_number: "0712345678",
	amount: 150_000,
	command_id: "BusinessPayment" as const,
	remarks: "Balance payout",
};

const sentBody = (): SentB2CBody => {
	const [, init] = fetchMock.mock.calls.at(-1) ?? [];
	return JSON.parse(String(init?.body));
};

const rejection = async <T>(call: () => Promise<T>): Promise<Error> => {
	try {
		await call();
	} catch (error) {
		if (!(error instanceof Error)) {
			throw error;
		}
		return error;
	}
	throw new Error("expected the call to reject");
};

const unsentRejection = async <T>(call: () => Promise<T>) => {
	const error = await rejection(call);
	expect(isRequestNotSent(error)).toBe(true);
	return error;
};

const documentedResult = (overrides?: {
	ResultType?: number | string;
	ResultCode?: number | string;
	OriginatorConversationID?: string;
	ConversationID?: string;
}) => {
	const resultParameters: Array<{ Key: string; Value: number | string }> = [
		{ Key: "TransactionAmount", Value: 10 },
		{ Key: "TransactionReceipt", Value: "NLJ7RT61SV" },
		{ Key: "B2CRecipientIsRegisteredCustomer", Value: "Y" },
		{ Key: "B2CChargesPaidAccountAvailableFunds", Value: -4510.0 },
		{
			Key: "ReceiverPartyPublicName",
			Value: "254708374149 - John Doe",
		},
		{ Key: "TransactionCompletedDateTime", Value: "19.12.2019 11:45:50" },
		{ Key: "B2CUtilityAccountAvailableFunds", Value: 10116.0 },
		{ Key: "B2CWorkingAccountAvailableFunds", Value: 900000.0 },
	];
	return {
		Result: {
			ResultType: 0,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			OriginatorConversationID: "oc-payout-1",
			ConversationID: "AG_20191219_00005797af5d7d75f652",
			TransactionID: "NLJ7RT61SV",
			ResultParameters: {
				ResultParameter: resultParameters,
			},
			ReferenceData: {
				ReferenceItem: {
					Key: "QueueTimeoutURL",
					Value:
						"https://internalsandbox.safaricom.co.ke/mpesa/b2cresults/v1/submit",
				},
			},
			...overrides,
		},
	};
};

beforeEach(() => {
	vi.stubEnv("DARAJA_CONSUMER_KEY", "consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "consumer-secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
	vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "precomputed-credential");
	fetchMock.mockResolvedValue({ data: ack, error: null });
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

describe("B2C v3 payment request", () => {
	test("posts to /mpesa/b2c/v3/paymentrequest", async () => {
		await client().b2cPayment(request, NO_CANCEL);

		expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
			"/mpesa/b2c/v3/paymentrequest",
		);
	});

	test("sends the documented v3 fields with the caller's OriginatorConversationID", async () => {
		await client().b2cPayment(
			{ ...request, occasion: "Refund of balance" },
			NO_CANCEL,
		);

		expect(sentBody()).toEqual({
			OriginatorConversationID: "oc-payout-1",
			InitiatorName: "testapi",
			SecurityCredential: "precomputed-credential",
			CommandID: "BusinessPayment",
			Amount: 1500,
			PartyA: "174379",
			PartyB: "254712345678",
			Remarks: "Balance payout",
			QueueTimeOutURL: "https://acme.test/api/billing/payment_intents/callback",
			ResultURL: "https://acme.test/api/billing/payment_intents/callback",
			Occasion: "Refund of balance",
		});
	});

	test("leaves Occasion out when the caller sends none", async () => {
		await client().b2cPayment(request, NO_CANCEL);

		expect(sentBody()).not.toHaveProperty("Occasion");
	});

	test("sends explicit result and timeout URLs unchanged", async () => {
		await client().b2cPayment(
			{
				...request,
				result_url: "https://acme.test/b2c/result",
				timeout_url: "https://acme.test/b2c/timeout",
			},
			NO_CANCEL,
		);

		expect(sentBody()).toMatchObject({
			ResultURL: "https://acme.test/b2c/result",
			QueueTimeOutURL: "https://acme.test/b2c/timeout",
		});
	});

	test.each(["SalaryPayment", "BusinessPayment", "PromotionPayment"] as const)(
		"accepts the %s command",
		async (command_id) => {
			await client().b2cPayment({ ...request, command_id }, NO_CANCEL);

			expect(sentBody().CommandID).toBe(command_id);
		},
	);

	test("returns the acknowledgement ids", async () => {
		await expect(
			client().b2cPayment(request, NO_CANCEL),
		).resolves.toMatchObject({
			ConversationID: "AG_20191219_00005797af5d7d75f652",
			OriginatorConversationID: "oc-payout-1",
		});
	});

	test("never replaces the caller's OriginatorConversationID", async () => {
		await client().b2cPayment(
			{
				...request,
				originator_conversation_id: "merchant-chosen-id",
			},
			NO_CANCEL,
		);

		expect(sentBody().OriginatorConversationID).toBe("merchant-chosen-id");
	});

	it.each([
		["a missing OriginatorConversationID", { originator_conversation_id: "" }],
		["a blank OriginatorConversationID", { originator_conversation_id: "  " }],
		["a fractional-shilling amount", { amount: 150_050 }],
		["a zero amount", { amount: 0 }],
		["a negative amount", { amount: -100 }],
		["an unknown command", { command_id: "TransferPayment" }],
		["a one-character Remarks", { remarks: "x" }],
		["a phone number that is not an M-PESA mobile", { phone_number: "12345" }],
	])("refuses %s before anything is sent", async (_, patch) => {
		const error = await unsentRejection(() =>
			client().b2cPayment(
				Object.assign<B2CPaymentRequest, object>({ ...request }, patch),
				NO_CANCEL,
			),
		);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	test("refuses a request without an initiator before anything is sent", async () => {
		vi.stubEnv("DARAJA_INITIATOR_NAME", "");

		const error = await unsentRejection(() =>
			client().b2cPayment(request, NO_CANCEL),
		);

		expect(error.message).toMatch(/initiator/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("the second Daraja app for B2C", () => {
	beforeEach(() => {
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "600998");
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "payouts-api");
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "b2c-credential");
	});

	test("uses the B2C short code, initiator and credential", async () => {
		await client().b2cPayment(request, NO_CANCEL);

		expect(sentBody()).toMatchObject({
			PartyA: "600998",
			InitiatorName: "payouts-api",
			SecurityCredential: "b2c-credential",
		});
	});

	test("falls back to the primary initiator and short code when B2C ones are unset", async () => {
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "");
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "");
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "");

		await client().b2cPayment(request, NO_CANCEL);

		expect(sentBody()).toMatchObject({
			PartyA: "174379",
			InitiatorName: "testapi",
			SecurityCredential: "precomputed-credential",
		});
	});

	test("does not take the primary credential when the B2C initiator is set without its own", async () => {
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "");

		const error = await unsentRejection(() =>
			client().b2cPayment(request, NO_CANCEL),
		);

		expect(error.message).toMatch(/security credential/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

const providerRejection = async <T>(call: () => Promise<T>) => {
	const error = await rejection(call);
	if (!(error instanceof ApiError)) throw error;
	return error;
};

describe("B2C rejections", () => {
	test("a non-zero ResponseCode maps through the B2C error map", async () => {
		fetchMock.mockResolvedValue({
			data: { ...ack, ResponseCode: "2001" },
			error: null,
		});

		const error = await providerRejection(() =>
			client().b2cPayment(request, NO_CANCEL),
		);

		expect(error.errorCode).toBe("payout_initiator_rejected");
		expect(error.context?.provider_code).toBe("2001");
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	test("500.002.1001 (duplicate OriginatorConversationID) is a definitive outcome", async () => {
		fetchMock.mockResolvedValue({
			data: null,
			error: {
				status: 500,
				errorCode: "500.002.1001",
				errorMessage: "Duplicate OriginatorConversationID",
			},
		});

		const error = await providerRejection(() =>
			client().b2cPayment(request, NO_CANCEL),
		);

		expect(error.errorCode).toBe("duplicate_transaction");
		expect(error.context?.provider_code).toBe("500.002.1001");
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
		expect(isFinalProviderRefusal(error)).toBe(false);
	});

	test.each(["500.003.1001", "500.001.1002", "500.002.2000"])(
		"another 5xx code (%s) stays an ambiguous outcome",
		async (errorCode) => {
			fetchMock.mockResolvedValue({
				data: null,
				error: { status: 500, errorCode, errorMessage: "Internal error" },
			});

			const error = await providerRejection(() =>
				client().b2cPayment(request, NO_CANCEL),
			);

			expect(classifyProviderInitiationFailure(error)).toEqual({
				kind: "ambiguous_transport_failure",
			});
		},
	);

	test("an unreadable acknowledgement is an ambiguous outcome", async () => {
		fetchMock.mockResolvedValue({
			data: { ResponseCode: "0" },
			error: null,
		});

		const error = await providerRejection(() =>
			client().b2cPayment(request, NO_CANCEL),
		);

		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "ambiguous_transport_failure",
		});
	});
});

describe("B2C error map", () => {
	const AT = new Date("2030-01-01T00:00:00.000Z");

	it.each([
		["1", "payout_insufficient_balance"],
		["2", "payout_amount_rejected"],
		["3", "payout_amount_rejected"],
		["4", "payout_limit_exceeded"],
		["8", "payout_limit_exceeded"],
		["11", "payout_not_accepted"],
		["21", "payout_initiator_rejected"],
		["2001", "payout_initiator_rejected"],
		["2006", "payout_not_accepted"],
		["2028", "payout_not_accepted"],
		["2040", "payout_recipient_rejected"],
		["8006", "payout_credential_locked"],
		["SFC_IC0003", "payout_initiator_rejected"],
		["500.002.1001", "duplicate_transaction"],
	])("B2C code %s maps to %s", (code, expected) => {
		expect(
			providerPaymentError("payout", code, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe(expected);
	});

	it("2001 means invalid initiator information for B2C, not a wrong PIN", () => {
		expect(
			providerPaymentError("payout", "2001", AT, MPESA_ERROR_SOURCE).error,
		).toMatchObject({
			type: "authentication_error",
			code: "payout_initiator_rejected",
			provider_code: "2001",
		});
	});

	it("an unlisted code becomes unknown_error", () => {
		expect(
			providerPaymentError("payout", "99999", AT, MPESA_ERROR_SOURCE).error
				.code,
		).toBe("unknown_error");
	});

	it("every B2C error has a message, action and docs URL that name no customer payment", () => {
		for (const code of ["1", "2001", "8006", "11", "2", "4", "2040"]) {
			const error = providerPaymentError(
				"payout",
				code,
				AT,
				MPESA_ERROR_SOURCE,
			).error;
			for (const field of [error.message, error.action, error.url]) {
				expect(field.trim()).not.toBe("");
			}
			expect(`${error.message} ${error.action}`).not.toMatch(/refund/i);
		}
	});
});

describe("parseB2CResult", () => {
	test("reads Safaricom's documented success Result with numeric parameter values", () => {
		const parsed = parseB2CResult(documentedResult());

		expect(parsed).toMatchObject({
			conversation_id: "AG_20191219_00005797af5d7d75f652",
			originator_conversation_id: "oc-payout-1",
			result_code: 0,
			result_type: 0,
			success: true,
			transaction_id: "NLJ7RT61SV",
			transaction_receipt: "NLJ7RT61SV",
			amount: 1000,
			recipient_is_registered_customer: true,
			receiver_party_public_name: "254708374149 - John Doe",
			charges_paid_account_funds: -451_000,
			utility_account_funds: 1_011_600,
			working_account_funds: 90_000_000,
		});
	});

	test("reads the completion time as Nairobi time", () => {
		expect(parseB2CResult(documentedResult()).completed_at).toBe(
			Date.UTC(2019, 11, 19, 8, 45, 50),
		);
	});

	test.each(["0", "1"])("accepts a string ResultType %s", (ResultType) => {
		const parsed = parseB2CResult(documentedResult({ ResultType }));

		expect(parsed.result_type).toBe(Number(ResultType));
	});

	test("accepts a string ResultCode and still reads success", () => {
		const parsed = parseB2CResult(documentedResult({ ResultCode: "0" }));

		expect(parsed.success).toBe(true);
		expect(parsed.result_code).toBe(0);
	});

	test("a failed Result without parameters is not a success and keeps its code", () => {
		const parsed = parseB2CResult({
			Result: {
				ResultType: "0",
				ResultCode: "2001",
				ResultDesc: "The initiator information is invalid.",
				OriginatorConversationID: "oc-payout-1",
				ConversationID: "AG_failed",
				TransactionID: "NLJ0000000",
			},
		});

		expect(parsed).toMatchObject({
			success: false,
			result_code: 2001,
			result_desc: "The initiator information is invalid.",
		});
		expect(parsed.amount).toBeUndefined();
		expect(parsed.utility_account_funds).toBeUndefined();
	});

	test("a Result without a ResultCode value of 0 never reads as success", () => {
		expect(parseB2CResult(documentedResult({ ResultCode: "" })).success).toBe(
			false,
		);
	});

	test("reads a recipient that is not a registered customer", () => {
		const body = documentedResult();
		body.Result.ResultParameters.ResultParameter[2] = {
			Key: "B2CRecipientIsRegisteredCustomer",
			Value: "N",
		};

		expect(parseB2CResult(body).recipient_is_registered_customer).toBe(false);
	});

	test.each([
		[10, 1000],
		[10.5, 1050],
		["250000", 25_000_000],
		["99.99", 9999],
	])("reads TransactionAmount %s as %s minor units", (value, expected) => {
		const body = documentedResult();
		body.Result.ResultParameters.ResultParameter[0] = {
			Key: "TransactionAmount",
			Value: value,
		};

		expect(parseB2CResult(body).amount).toBe(expected);
	});

	test("reads a single ResultParameter object instead of an array", () => {
		const parsed = parseB2CResult({
			Result: {
				...documentedResult().Result,
				ResultParameters: {
					ResultParameter: { Key: "TransactionReceipt", Value: "NLJ7RT61SV" },
				},
			},
		});

		expect(parsed.transaction_receipt).toBe("NLJ7RT61SV");
	});

	test("the shared Result schema accepts a string ResultType for status results too", () => {
		expect(
			parseTransactionStatusResultBody(documentedResult({ ResultType: "0" }))
				.result_type,
		).toBe(0);
	});

	test("rejects a body that is not a Result", () => {
		expect(() => parseB2CResult({ Body: {} })).toThrow();
	});
});

describe("issuing a B2C payment", () => {
	const redisStub = () => {
		const store = new Map<string, unknown>();
		const order: string[] = [];
		return {
			store,
			order,
			redis: {
				// SAFETY: in-memory test map returns the value stored under key for the caller's expected type T.
				get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
				set: async <T>(key: string, value: T) => {
					order.push(`set:${key}`);
					store.set(key, value);
				},
			},
		};
	};

	test("records the ID before the HTTP call and the ConversationID after it", async () => {
		const { redis, order, store } = redisStub();
		const b2cPayment = vi.fn(async () => {
			order.push("send");
			return ack;
		});

		await issueB2CPayment({ b2cPayment }, redis, request, NO_CANCEL);

		expect(order).toEqual([
			`set:${issuedRequestKey("oc-payout-1")}`,
			"send",
			`set:${issuedRequestKey("oc-payout-1")}`,
		]);
		expect(store.get(issuedRequestKey("oc-payout-1"))).toEqual({
			kind: "b2c",
			conversation_id: ack.ConversationID,
		});
	});

	test("sends nothing when the ID cannot be recorded", async () => {
		const b2cPayment = vi.fn(async () => ack);
		const redis = {
			set: async () => {
				throw new Error("redis down");
			},
		};

		await expect(
			issueB2CPayment({ b2cPayment }, redis, request, NO_CANCEL),
		).rejects.toThrow("redis down");
		expect(b2cPayment).not.toHaveBeenCalled();
	});

	test("keeps the recorded ID when the call fails", async () => {
		const { redis } = redisStub();
		const b2cPayment = vi.fn(async () => {
			throw new Error("socket hang up");
		});

		await expect(
			issueB2CPayment({ b2cPayment }, redis, request, NO_CANCEL),
		).rejects.toThrow("socket hang up");
		await expect(findIssuedRequest(redis, "oc-payout-1")).resolves.toEqual({
			kind: "b2c",
		});
	});
});

describe("B2C Results on the shared callback route", () => {
	const setup = async (issued?: { conversation_id?: string }) => {
		const store = new Map<string, unknown>();
		if (issued) {
			store.set(issuedRequestKey("oc-payout-1"), { kind: "b2c", ...issued });
		}
		const redis = {
			// SAFETY: in-memory test map returns the value stored under key for the caller's expected type T.
			get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		};
		const internalAdapter = {
			findPayoutByOriginatorConversationId: vi.fn(async () => null),
			createEvent: vi.fn(async () => ({ id: "evt_1" })),
			findRefundByProviderReference: vi.fn(async () => null),
			findRefundById: vi.fn(async () => null),
			findTransactionByProviderReference: vi.fn(async () => null),
			findProviderEventRecord: vi.fn(async () => null),
			updateTransactionStatusIfCurrent: vi.fn(async () => null),
			createProviderEventRecord: vi.fn(async () => null),
		};
		const add = vi.fn(async () => ({ id: "job_1" }));
		// SAFETY: processDarajaCallback only accesses these internalAdapter, internalQueues, and options.redis members.
		const context = {
			internalAdapter,
			internalQueues: { payment: { add } },
			options: { redis },
		} as never;
		return { context, internalAdapter, add };
	};

	test("matches the Result of an issued payout", async () => {
		const { context, add } = await setup({
			conversation_id: "AG_20191219_00005797af5d7d75f652",
		});

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome).toMatchObject({
			kind: "b2c_result",
			matched: true,
			interim: false,
			result: { success: true, amount: 1000 },
		});
		expect(add).not.toHaveBeenCalled();
	});

	test("matches a Result that arrives before the acknowledgement was recorded", async () => {
		const { context } = await setup({});

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome).toMatchObject({ kind: "b2c_result", matched: true });
	});

	test("does not match a Result for an ID that was never issued", async () => {
		const { context, add } = await setup();

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome).toMatchObject({
			kind: "transaction_status",
			matched: false,
			rejection: "unknown_originator_conversation",
		});
		expect(add).not.toHaveBeenCalled();
	});

	test("refuses a Result whose ConversationID differs from the acknowledged one", async () => {
		const { context } = await setup({ conversation_id: "AG_other" });

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome).toMatchObject({
			kind: "b2c_result",
			matched: false,
			rejection: "conversation_mismatch",
		});
	});

	test("flags a Result with ResultType 1 as interim", async () => {
		const { context } = await setup({
			conversation_id: "AG_20191219_00005797af5d7d75f652",
		});

		const outcome = await processDarajaCallback(
			context,
			documentedResult({ ResultType: "1" }),
		);

		expect(outcome).toMatchObject({
			kind: "b2c_result",
			matched: true,
			interim: true,
		});
	});

	test("matches a queue timeout body that names an issued payout", async () => {
		const { context } = await setup({});

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: "oc-payout-1",
			ResultDesc: "The service request timed out",
		});

		expect(outcome).toMatchObject({
			kind: "b2c_timeout",
			matched: true,
			originator_conversation_id: "oc-payout-1",
		});
	});

	test("leaves a timeout body for an unissued ID with the Transaction Status timeouts", async () => {
		const { context } = await setup();

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: "oc-payout-1",
		});

		expect(outcome).toMatchObject({ kind: "transaction_status_timeout" });
	});

	test("records the B2C kind and outcome of a matched Result in the callback log", async () => {
		const { context } = await setup({});

		const outcome = darajaCallbackOutcome(
			await processDarajaCallback(context, documentedResult()),
		);

		expect(outcome).toMatchObject({
			kind: "b2c_result",
			outcome: "processed",
			provider_reference: "oc-payout-1",
			receipt_number: "NLJ7RT61SV",
			amount: 1000,
		});
	});

	test("logs an interim and a mismatched Result under their own outcomes", async () => {
		const interim = await setup({});
		const mismatch = await setup({ conversation_id: "AG_other" });

		expect(
			darajaCallbackOutcome(
				await processDarajaCallback(
					interim.context,
					documentedResult({ ResultType: 1 }),
				),
			),
		).toMatchObject({ outcome: "interim_result" });
		expect(
			darajaCallbackOutcome(
				await processDarajaCallback(mismatch.context, documentedResult()),
			),
		).toMatchObject({
			outcome: "unmatched",
			outcome_code: "conversation_mismatch",
		});
	});
});
