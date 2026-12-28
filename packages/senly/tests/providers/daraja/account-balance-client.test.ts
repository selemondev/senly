import { ApiError, providerPaymentError } from "@senly/errors";
import { createDarajaClient } from "@senly/provider/daraja/client";
import {
	parseAccountBalanceResult,
	parseTransactionStatusResultBody,
	type AccountBalanceRequest,
} from "@senly/provider/daraja/contracts";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import type { DarajaSettings } from "@senly/provider/daraja/protocol";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
	NO_CANCEL,
	darajaClientOptions,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";
const fetchMock = vi.fn();
const unsent = new Set<unknown>();
let settings: DarajaSettings;
const client = () =>
	createDarajaClient({
		...darajaClientOptions(fetchMock, () => "https://acme.test/api/billing"),
		settings: () => settings,
		markRequestNotSent: (cause) => unsent.add(cause),
	});
const ack = {
	OriginatorConversationID: "515-5258085-1",
	ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
};

const DOCUMENTED_BALANCE =
	"Working Account|KES|700000.00|700000.00|0.00|0.00&Float Account|KES|0.00|0.00|0.00|0.00&Utility Account|KES|228037.00|228037.00|0.00|0.00&Charges Paid Account|KES|-1540.00|-1540.00|0.00|0.00&Organization Settlement Account|KES|0.00|0.00|0.00|0.00";

type AccountBalancePayload = {
	Initiator?: string;
	SecurityCredential?: string;
	CommandID?: string;
	PartyA?: string;
	IdentifierType?: string;
	Remarks?: string;
	QueueTimeOutURL?: string;
	ResultURL?: string;
};

const sentBody = (): AccountBalancePayload => {
	const [init] = fetchMock.mock.calls.at(-1) ?? [];
	return JSON.parse(String(init?.body));
};

const rejection = async <T>(call: () => Promise<T>): Promise<Error> => {
	try {
		await call();
	} catch (cause) {
		if (cause instanceof Error) return cause;
		throw cause;
	}
	throw new Error("expected the call to reject");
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
	const initiator = {
		name: "testapi",
		securityCredential: "precomputed-credential",
		password: undefined,
	};
	settings = {
		...TEST_DARAJA_SETTINGS,
		refund: { initiator },
		balance: { initiator },
		payout: { ...TEST_DARAJA_SETTINGS.payout!, initiator },
	};
	unsent.clear();
	fetchMock.mockResolvedValue({ data: ack, error: null });
});

afterEach(() => {
	fetchMock.mockReset();
});

describe("Account Balance request", () => {
	test("posts to /mpesa/accountbalance/v1/query", async () => {
		await client().accountBalance({}, NO_CANCEL);

		expect(fetchMock.mock.calls.at(-1)?.[0].path).toBe(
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
		expect(unsent.has(error)).toBe(true);
	});

	test("refuses a request without an initiator before anything is sent", async () => {
		settings.payout!.initiator.name = "";

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(error.message).toMatch(/initiator/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("refuses a request without a security credential before anything is sent", async () => {
		settings.balance!.initiator.securityCredential = undefined;

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(error.message).toMatch(/security credential/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("Account Balance for the second Daraja app", () => {
	beforeEach(() => {
		settings.payout = {
			...settings.payout!,
			shortCode: "600998",
			initiator: {
				name: "payouts-api",
				securityCredential: "b2c-credential",
				password: undefined,
			},
		};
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
		settings.payout!.initiator.securityCredential = undefined;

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

		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) throw new Error("expected ApiError");
		expect(error.errorCode).toBe(expected);
		expect(error.context?.provider_code).toBe(ResponseCode);
		expect(unsent.has(error)).toBe(false);
	});

	test("an unreadable acknowledgement is an ambiguous outcome", async () => {
		fetchMock.mockResolvedValue({ data: { ResponseCode: "0" }, error: null });

		const error = await rejection(() => client().accountBalance({}, NO_CANCEL));

		expect(unsent.has(error)).toBe(false);
		expect(error).toBeInstanceOf(ApiError);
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

	test("reads signed balances at the reported precision and rejects invalid amounts", () => {
		const { accounts } = parseAccountBalanceResult(
			documentedResult({
				AccountBalance: [
					"Working|JPY|500.00|183|0|0",
					"Reserve|KWD|12.345|-10.025|0|0",
					"Invalid|ZZZ|100|10|0|0",
					"Rounded|KES|100|10.001|0|0",
					"Exact|KES|90071992547409.91|90071992547409.91|0|0",
				].join("&"),
			}),
		);
		expect(
			accounts.map((account) => [account.currency, account.available]),
		).toEqual([
			["JPY", 183],
			["KWD", -10025],
			["KES", Number.MAX_SAFE_INTEGER],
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
			parseAccountBalanceResult(documentedResult({ ResultCode: "" })).success,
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

test("a balance-only app uses its own credentials without needing reversal privileges", async () => {
	settings.refund = undefined;
	await client().accountBalance({}, NO_CANCEL);
	expect(sentBody()).toMatchObject({
		Initiator: "testapi",
		SecurityCredential: "precomputed-credential",
	});
});
test("a balance query never borrows the reversal app credential", async () => {
	settings.refund = {
		initiator: {
			name: "reversal",
			securityCredential: "private-reversal",
			password: undefined,
		},
	};
	await client().accountBalance({}, NO_CANCEL);
	expect(sentBody()).toMatchObject({
		Initiator: "testapi",
		SecurityCredential: "precomputed-credential",
	});
});
test("a balance query cannot use a whitespace-only credential", async () => {
	settings.balance!.initiator.securityCredential = "  ";
	const error = await rejection(() => client().accountBalance({}, NO_CANCEL));
	expect(unsent.has(error)).toBe(true);
	expect(fetchMock).not.toHaveBeenCalled();
});
