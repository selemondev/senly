import {
	type ApiError,
	MPESA_ERROR_SOURCE,
	providerPaymentError,
} from "@senly/errors";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { darajaCallbackOutcome } from "@/core/providers/daraja/callback-log";
import { createDarajaClient } from "@/core/providers/daraja/client";
import {
	parseAccountBalanceResult,
	parseTransactionStatusResultBody,
} from "@/core/providers/daraja/contracts";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import {
	findIssuedRequest,
	issueAccountBalanceQuery,
	issuedRequestKey,
} from "@/core/providers/daraja/issued-requests";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { drainDeliveries } from "@/core/providers/daraja/simulator";
import { createSimulatorFetch } from "@/core/providers/daraja/simulator/fetch";
import type { AccountBalanceRequest } from "@/core/providers/daraja/types";
import type { $fetch } from "@/core/utils/fetch";
import { NO_CANCEL } from "@/test-support/daraja";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

const client = () =>
	createDarajaClient({ baseURL: "https://acme.test/api/billing", fetch });

const ack = {
	OriginatorConversationID: "515-5258085-1",
	ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
};

const DOCUMENTED_BALANCE =
	"Working Account|KES|700000.00|700000.00|0.00|0.00&Float Account|KES|0.00|0.00|0.00|0.00&Utility Account|KES|228037.00|228037.00|0.00|0.00&Charges Paid Account|KES|-1540.00|-1540.00|0.00|0.00&Organization Settlement Account|KES|0.00|0.00|0.00|0.00";

const sentBody = (): Record<string, unknown> => {
	const [, init] = fetchMock.mock.calls.at(-1) ?? [];
	return JSON.parse(String(init?.body));
};

const rejection = async (call: () => Promise<unknown>) => {
	const error = await call().then(
		() => {
			throw new Error("expected the call to reject");
		},
		(cause: unknown) => cause,
	);
	return error as ApiError;
};

const documentedResult = (overrides?: {
	ResultType?: number | string;
	ResultCode?: number | string;
	OriginatorConversationID?: string;
	ConversationID?: string;
	AccountBalance?: string;
	BOCompletedTime?: number | string;
}) => {
	const { AccountBalance, BOCompletedTime, ...result } = overrides ?? {};
	return {
		Result: {
			ResultType: 0,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			OriginatorConversationID: "515-5258085-1",
			ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
			TransactionID: "QBL0000000",
			ResultParameters: {
				ResultParameter: [
					{
						Key: "AccountBalance",
						Value: AccountBalance ?? DOCUMENTED_BALANCE,
					},
					{ Key: "BOCompletedTime", Value: BOCompletedTime ?? 20220221121544 },
				],
			},
			ReferenceData: {
				ReferenceItem: {
					Key: "QueueTimeoutURL",
					Value:
						"https://internalsandbox.safaricom.co.ke/mpesa/abresults/v1/submit",
				},
			},
			...result,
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

describe("Account Balance request", () => {
	test("posts to /mpesa/accountbalance/v1/query", async () => {
		await client().accountBalance({}, NO_CANCEL);

		expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
			"/mpesa/accountbalance/v1/query",
		);
	});

	test("sends the documented fields for the primary shortcode", async () => {
		await client().accountBalance({}, NO_CANCEL);

		expect(sentBody()).toEqual({
			Initiator: "testapi",
			SecurityCredential: "precomputed-credential",
			CommandID: "AccountBalance",
			PartyA: "174379",
			IdentifierType: "4",
			Remarks: "Account balance",
			QueueTimeOutURL: "https://acme.test/api/billing/payment_intents/callback",
			ResultURL: "https://acme.test/api/billing/payment_intents/callback",
		});
	});

	test("sends caller Remarks", async () => {
		await client().accountBalance({ remarks: "Float check" }, NO_CANCEL);

		expect(sentBody().Remarks).toBe("Float check");
	});

	test("sends explicit result and timeout URLs unchanged", async () => {
		await client().accountBalance(
			{
				result_url: "https://acme.test/balance/result",
				timeout_url: "https://acme.test/balance/timeout",
			},
			NO_CANCEL,
		);

		expect(sentBody()).toMatchObject({
			ResultURL: "https://acme.test/balance/result",
			QueueTimeOutURL: "https://acme.test/balance/timeout",
		});
	});

	test("returns the acknowledgement ids", async () => {
		await expect(client().accountBalance({}, NO_CANCEL)).resolves.toMatchObject(
			{
				OriginatorConversationID: "515-5258085-1",
				ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
			},
		);
	});

	test("sends no OriginatorConversationID of its own", async () => {
		await client().accountBalance({}, NO_CANCEL);

		expect(sentBody()).not.toHaveProperty("OriginatorConversationID");
	});

	it.each([
		["a one-character Remarks", { remarks: "x" }],
		["a Remarks over 100 characters", { remarks: "x".repeat(101) }],
		["an unknown app", { app: "third" }],
	])("refuses %s before anything is sent", async (_, patch) => {
		const error = await rejection(() =>
			client().accountBalance(
				Object.assign<AccountBalanceRequest, object>({}, patch),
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

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(error.message).toMatch(/initiator/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("refuses a request without a security credential before anything is sent", async () => {
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "");

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(error.message).toMatch(/security credential/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("Account Balance for the second Daraja app", () => {
	beforeEach(() => {
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "600998");
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "payouts-api");
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "b2c-credential");
	});

	test("the b2c app queries the B2C short code with the B2C initiator", async () => {
		await client().accountBalance({ app: "b2c" }, NO_CANCEL);

		expect(sentBody()).toMatchObject({
			PartyA: "600998",
			Initiator: "payouts-api",
			SecurityCredential: "b2c-credential",
		});
	});

	test("the primary app keeps the primary short code and initiator", async () => {
		await client().accountBalance({ app: "primary" }, NO_CANCEL);

		expect(sentBody()).toMatchObject({
			PartyA: "174379",
			Initiator: "testapi",
			SecurityCredential: "precomputed-credential",
		});
	});

	test("the b2c app does not take the primary credential when its initiator has none", async () => {
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "");

		const error = await rejection(() =>
			client().accountBalance({ app: "b2c" }, NO_CANCEL),
		);

		expect(error.message).toMatch(/security credential/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("Account Balance rejections", () => {
	test.each([
		["2001", "account_balance_initiator_rejected"],
		["8006", "account_balance_credential_locked"],
		["2006", "account_balance_not_accepted"],
	])("ResponseCode %s maps to %s", async (ResponseCode, expected) => {
		fetchMock.mockResolvedValue({
			data: { ...ack, ResponseCode },
			error: null,
		});

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(error.errorCode).toBe(expected);
		expect(error.context?.provider_code).toBe(ResponseCode);
		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "definitive_rejection",
		});
	});

	test("an unreadable acknowledgement is an ambiguous outcome", async () => {
		fetchMock.mockResolvedValue({ data: { ResponseCode: "0" }, error: null });

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(classifyProviderInitiationFailure(error)).toEqual({
			kind: "ambiguous_transport_failure",
		});
	});
});

describe("Account Balance error map", () => {
	const AT = new Date("2030-01-01T00:00:00.000Z");

	it.each([
		["11", "account_balance_not_accepted"],
		["21", "account_balance_initiator_rejected"],
		["2001", "account_balance_initiator_rejected"],
		["2006", "account_balance_not_accepted"],
		["2028", "account_balance_not_accepted"],
		["8006", "account_balance_credential_locked"],
		["SFC_IC0003", "account_balance_initiator_rejected"],
	])("code %s maps to %s", (code, expected) => {
		expect(
			providerPaymentError("balance", code, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe(expected);
	});

	it("an unlisted code becomes unknown_error", () => {
		expect(
			providerPaymentError("balance", "99999", AT, MPESA_ERROR_SOURCE).error
				.code,
		).toBe("unknown_error");
	});

	it("every Account Balance error has a message, action and docs URL that name no refund or payout", () => {
		for (const code of ["2001", "8006", "11"]) {
			const error = providerPaymentError(
				"balance",
				code,
				AT,
				MPESA_ERROR_SOURCE,
			).error;
			for (const field of [error.message, error.action, error.url]) {
				expect(field.trim()).not.toBe("");
			}
			expect(`${error.message} ${error.action}`).not.toMatch(/refund|payout/i);
		}
	});
});

describe("parseAccountBalanceResult", () => {
	test("reads Safaricom's documented Result into five accounts", () => {
		const result = parseAccountBalanceResult(documentedResult());

		expect(result).toMatchObject({
			conversation_id: "AG_20220221_201035c8b2d9e2f2d4a9",
			originator_conversation_id: "515-5258085-1",
			result_code: 0,
			result_type: 0,
			success: true,
			transaction_id: "QBL0000000",
		});
		expect(result.accounts.map((account) => account.name)).toEqual([
			"Working Account",
			"Float Account",
			"Utility Account",
			"Charges Paid Account",
			"Organization Settlement Account",
		]);
	});

	test("reads each account's four amounts in minor units", () => {
		const { accounts } = parseAccountBalanceResult(
			documentedResult({
				AccountBalance: "Utility Account|KES|228037.50|228000.25|10.00|27.25",
			}),
		);

		expect(accounts).toEqual([
			{
				name: "Utility Account",
				currency: "KES",
				current: 22_803_750,
				available: 22_800_025,
				reserved: 1000,
				uncleared: 2725,
			},
		]);
	});

	test("keeps the sign of an overdrawn Charges Paid Account", () => {
		const { accounts } = parseAccountBalanceResult(documentedResult());

		expect(
			accounts.find((a) => a.name === "Charges Paid Account"),
		).toMatchObject({ current: -154_000, available: -154_000 });
	});

	test("reads the completion time as Nairobi time", () => {
		const { completed_at } = parseAccountBalanceResult(documentedResult());

		expect(completed_at).toBe(Date.parse("2022-02-21T12:15:44+03:00"));
	});

	test("reads a completion time sent as a string", () => {
		const { completed_at } = parseAccountBalanceResult(
			documentedResult({ BOCompletedTime: "20220221121544" }),
		);

		expect(completed_at).toBe(Date.parse("2022-02-21T12:15:44+03:00"));
	});

	test("accepts a string ResultType and ResultCode", () => {
		const result = parseAccountBalanceResult(
			documentedResult({ ResultType: "0", ResultCode: "0" }),
		);

		expect(result).toMatchObject({
			result_type: 0,
			result_code: 0,
			success: true,
		});
	});

	test("a failed Result without parameters is not a success and has no accounts", () => {
		const result = parseAccountBalanceResult({
			Result: {
				ResultType: 0,
				ResultCode: 2001,
				ResultDesc: "The initiator information is invalid.",
				OriginatorConversationID: "515-5258085-1",
				ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
				TransactionID: "QBL0000000",
			},
		});

		expect(result).toMatchObject({
			success: false,
			result_code: 2001,
			accounts: [],
		});
	});

	test("a Result without a ResultCode of 0 never reads as success", () => {
		expect(
			parseAccountBalanceResult(documentedResult({ ResultCode: "" as never }))
				.success,
		).toBe(false);
	});

	test("reads a single ResultParameter object instead of an array", () => {
		const body = documentedResult();
		const result = {
			Result: {
				...body.Result,
				ResultParameters: {
					ResultParameter: {
						Key: "AccountBalance",
						Value: "Utility Account|KES|10.00|10.00|0.00|0.00",
					},
				},
			},
		};

		expect(parseAccountBalanceResult(result).accounts).toHaveLength(1);
	});

	test("drops a segment with the wrong number of fields and keeps the rest", () => {
		const { accounts } = parseAccountBalanceResult(
			documentedResult({
				AccountBalance:
					"Working Account|KES|10.00|10.00&Utility Account|KES|5.00|5.00|0.00|0.00",
			}),
		);

		expect(accounts.map((a) => a.name)).toEqual(["Utility Account"]);
	});

	test("drops a segment whose amount is not a number", () => {
		const { accounts } = parseAccountBalanceResult(
			documentedResult({
				AccountBalance:
					"Working Account|KES|abc|10.00|0.00|0.00&Utility Account|KES|5.00|5.00|0.00|0.00",
			}),
		);

		expect(accounts.map((a) => a.name)).toEqual(["Utility Account"]);
	});

	test("reads an empty AccountBalance as no accounts", () => {
		expect(
			parseAccountBalanceResult(documentedResult({ AccountBalance: "" }))
				.accounts,
		).toEqual([]);
	});

	test("keeps the raw result parameters", () => {
		expect(
			parseAccountBalanceResult(documentedResult()).result_parameters
				.AccountBalance,
		).toBe(DOCUMENTED_BALANCE);
	});

	test("rejects a body that is not a Result", () => {
		expect(() => parseAccountBalanceResult({ nope: true })).toThrow();
	});

	test("the shared Result parser still reads the same body", () => {
		expect(
			parseTransactionStatusResultBody(documentedResult()).result_parameters
				.AccountBalance,
		).toBe(DOCUMENTED_BALANCE);
	});
});

describe("issuing an Account Balance query", () => {
	const redisStub = () => {
		const store = new Map<string, unknown>();
		return {
			store,
			redis: {
				get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
				set: async <T>(key: string, value: T) => {
					store.set(key, value);
				},
			},
		};
	};

	test("records the acknowledged OriginatorConversationID with its ConversationID and app", async () => {
		const { redis, store } = redisStub();
		const accountBalance = vi.fn(async () => ack);

		await issueAccountBalanceQuery({ accountBalance }, redis, {}, NO_CANCEL);

		expect(store.get(issuedRequestKey("515-5258085-1"))).toEqual({
			kind: "account_balance",
			conversation_id: ack.ConversationID,
			app: "primary",
		});
	});

	test("records the b2c app", async () => {
		const { redis } = redisStub();
		const accountBalance = vi.fn(async () => ack);

		await issueAccountBalanceQuery(
			{ accountBalance },
			redis,
			{ app: "b2c" },
			NO_CANCEL,
		);

		await expect(findIssuedRequest(redis, "515-5258085-1")).resolves.toEqual({
			kind: "account_balance",
			conversation_id: ack.ConversationID,
			app: "b2c",
		});
	});

	test("records nothing when the call fails", async () => {
		const { redis, store } = redisStub();
		const accountBalance = vi.fn(async () => {
			throw new Error("socket hang up");
		});

		await expect(
			issueAccountBalanceQuery({ accountBalance }, redis, {}, NO_CANCEL),
		).rejects.toThrow("socket hang up");
		expect(store.size).toBe(0);
	});
});

describe("Account Balance Results on the shared callback route", () => {
	const setup = async (issued?: {
		kind?: "account_balance" | "b2c";
		conversation_id?: string;
		app?: "primary" | "b2c";
	}) => {
		const store = new Map<string, unknown>();
		if (issued) {
			store.set(issuedRequestKey("515-5258085-1"), {
				kind: "account_balance",
				...issued,
			});
		}
		const redis = {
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
		const context = {
			internalAdapter,
			internalQueues: { payment: { add } },
			options: { redis },
		} as never;
		return { context, internalAdapter, add };
	};

	test("matches the Result of an issued query and names its app", async () => {
		const { context, add } = await setup({
			conversation_id: "AG_20220221_201035c8b2d9e2f2d4a9",
			app: "b2c",
		});

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome).toMatchObject({
			kind: "account_balance_result",
			matched: true,
			interim: false,
			app: "b2c",
			result: { success: true },
		});
		expect(add).not.toHaveBeenCalled();
	});

	test("defaults the app to primary for a record without one", async () => {
		const { context } = await setup({});

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome).toMatchObject({
			kind: "account_balance_result",
			app: "primary",
		});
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
			kind: "account_balance_result",
			matched: false,
			rejection: "conversation_mismatch",
		});
	});

	test("flags a Result with ResultType 1 as interim", async () => {
		const { context } = await setup({});

		const outcome = await processDarajaCallback(
			context,
			documentedResult({ ResultType: "1" }),
		);

		expect(outcome).toMatchObject({
			kind: "account_balance_result",
			matched: true,
			interim: true,
		});
	});

	test("reads a failed Result as matched but not successful", async () => {
		const { context } = await setup({});

		const outcome = await processDarajaCallback(
			context,
			documentedResult({ ResultCode: 2001 }),
		);

		expect(outcome).toMatchObject({
			kind: "account_balance_result",
			matched: true,
			result: { success: false, result_code: 2001 },
		});
	});

	test("a B2C record is never read as an Account Balance Result", async () => {
		const { context } = await setup({ kind: "b2c" });

		const outcome = await processDarajaCallback(context, documentedResult());

		expect(outcome.kind).toBe("b2c_result");
	});

	test("matches a queue timeout body that names an issued query", async () => {
		const { context } = await setup({ app: "b2c" });

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: "515-5258085-1",
			ResultDesc: "The service request timed out",
		});

		expect(outcome).toMatchObject({
			kind: "account_balance_timeout",
			matched: true,
			app: "b2c",
			originator_conversation_id: "515-5258085-1",
		});
	});

	test("leaves a timeout body for an unissued ID with the Transaction Status timeouts", async () => {
		const { context } = await setup();

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: "515-5258085-1",
		});

		expect(outcome).toMatchObject({ kind: "transaction_status_timeout" });
	});

	test("records the Account Balance kind and outcome of a matched Result in the callback log", async () => {
		const { context } = await setup({});

		const outcome = darajaCallbackOutcome(
			await processDarajaCallback(context, documentedResult()),
		);

		expect(outcome).toMatchObject({
			kind: "account_balance_result",
			outcome: "processed",
			provider_reference: "515-5258085-1",
			result_code: 0,
		});
	});

	test("logs an interim, a mismatched and a timed-out query under their own outcomes", async () => {
		const interim = await setup({});
		const mismatch = await setup({ conversation_id: "AG_other" });
		const timeout = await setup({});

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
		expect(
			darajaCallbackOutcome(
				await processDarajaCallback(timeout.context, {
					OriginatorConversationID: "515-5258085-1",
				}),
			),
		).toMatchObject({
			kind: "account_balance_result",
			outcome: "processed",
			outcome_code: "timeout",
		});
	});
});

describe("the test-clock simulator", () => {
	const simulate = async () => {
		const store = new Map<string, unknown>();
		const redis = {
			get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		};
		const deliveries: Request[] = [];
		const deliver = vi.fn(async (request: Request) => {
			deliveries.push(request.clone());
			return new Response("{}");
		});
		const backend = { hset: vi.fn(), hdel: vi.fn(async () => 1) };
		const deps = {
			testClockId: "tc_balance",
			internalAdapter: {},
			deliver,
			queues: {
				payment: {
					qualifiedName: "payment",
					getBackend: () => ({ client: Promise.resolve(backend) }),
				},
			},
			redis,
		} as never;
		const simulated = createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch: createSimulatorFetch(deps),
		});
		const response = await issueAccountBalanceQuery(
			simulated,
			redis,
			{},
			NO_CANCEL,
		);
		await drainDeliveries("tc_balance");
		return { response, deliveries, store };
	};

	test("answers the Account Balance path with an acceptance", async () => {
		const { response } = await simulate();

		expect(response).toMatchObject({
			ResponseCode: "0",
			OriginatorConversationID: expect.any(String),
			ConversationID: expect.stringMatching(/^AG_/),
		});
	});

	test("posts one Result to the callback URL after the query was recorded", async () => {
		const { deliveries, response } = await simulate();

		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]?.url).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
		const result = parseAccountBalanceResult(await deliveries[0]?.json());
		expect(result.originator_conversation_id).toBe(
			response.OriginatorConversationID,
		);
		expect(result.conversation_id).toBe(response.ConversationID);
	});

	test("delivers five KES accounts that the parser reads", async () => {
		const { deliveries } = await simulate();

		const result = parseAccountBalanceResult(await deliveries[0]?.json());

		expect(result.success).toBe(true);
		expect(result.accounts.map((account) => account.currency)).toEqual([
			"KES",
			"KES",
			"KES",
			"KES",
			"KES",
		]);
		expect(
			result.accounts.find((account) => account.name === "Utility Account")
				?.available,
		).toBe(100_000_000);
	});

	test("delivers a Result that the shared callback route matches", async () => {
		const { deliveries, store } = await simulate();
		const redis = {
			get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		};
		const context = {
			internalAdapter: { createEvent: async () => ({ id: "evt_1" }) },
			options: { redis },
		} as never;

		const outcome = await processDarajaCallback(
			context,
			await deliveries[0]?.json(),
		);

		expect(outcome).toMatchObject({
			kind: "account_balance_result",
			matched: true,
			interim: false,
		});
	});
});
