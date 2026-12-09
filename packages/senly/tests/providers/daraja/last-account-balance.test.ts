import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { issuedRequestKey } from "@/core/providers/daraja/issued-requests";
import {
	findLastAccountBalance,
	findRefundBalanceShortfall,
	REFUND_BALANCE_MAX_AGE_MS,
	recordLastAccountBalance,
	refundFundingAccount,
} from "@/core/providers/daraja/last-account-balance";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import type { ParsedAccountBalanceResult } from "@/core/providers/daraja/types";

const NOW = new Date("2030-01-01T12:00:00.000Z");

const redisStub = () => {
	const store = new Map<string, unknown>();
	return {
		store,
		redis: {
			// SAFETY: in-memory test map returns the value stored under key for the caller's expected type T.
			get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		},
	};
};

const parsed = (
	accounts: Array<[name: string, available: number, currency?: string]>,
	completed_at?: number,
): ParsedAccountBalanceResult => ({
	conversation_id: "AG_1",
	originator_conversation_id: "oc-1",
	result_code: 0,
	result_desc: "ok",
	result_type: 0,
	success: true,
	accounts: accounts.map(([name, available, currency]) => ({
		name,
		currency: currency ?? "KES",
		current: available,
		available,
		reserved: 0,
		uncleared: 0,
	})),
	completed_at,
	result_parameters: {},
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("the last known Account Balance", () => {
	test("keeps the available amount of each account with the time it was read", async () => {
		const { redis } = redisStub();

		await recordLastAccountBalance(
			redis,
			"primary",
			parsed([["Utility Account", 150_000]], 1_700_000_000_000),
		);

		await expect(findLastAccountBalance(redis, "primary")).resolves.toEqual({
			app: "primary",
			recorded_at: NOW.getTime(),
			completed_at: 1_700_000_000_000,
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 150_000 },
			],
		});
	});

	test("keeps each app apart", async () => {
		const { redis } = redisStub();

		await recordLastAccountBalance(
			redis,
			"b2c",
			parsed([["Utility Account", 5]]),
		);

		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
		await expect(findLastAccountBalance(redis, "b2c")).resolves.not.toBeNull();
	});

	test("reads nothing from a damaged record", async () => {
		const { redis, store } = redisStub();
		store.set("provider:daraja:account_balance:primary", { accounts: "none" });

		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});
});

describe("the refund balance check", () => {
	const record = async (
		accounts: Array<[string, number, string?]>,
		ageMs = 0,
	) => {
		const { redis } = redisStub();
		vi.setSystemTime(new Date(NOW.getTime() - ageMs));
		await recordLastAccountBalance(redis, "primary", parsed(accounts));
		vi.setSystemTime(NOW);
		return redis;
	};

	test("names the Utility Account as the account of a paybill refund", () => {
		expect(refundFundingAccount(undefined)).toBe("Utility Account");
		expect(
			refundFundingAccount({
				transactionType: "paybill",
				callbackSourceIps: [],
			}),
		).toBe("Utility Account");
	});

	test("names the Working Account as the account of a till refund", () => {
		expect(
			refundFundingAccount({
				transactionType: "till",
				tillNumber: "123456",
				callbackSourceIps: [],
			}),
		).toBe("Working Account");
	});

	test("reports the shortfall when the account holds less than the refund", async () => {
		const redis = await record([["Utility Account", 99_900]], 60_000);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toEqual({
			account: "Utility Account",
			available: 99_900,
			recorded_at: NOW.getTime() - 60_000,
		});
	});

	test("lets a refund equal to the balance through", async () => {
		const redis = await record([["Utility Account", 100_000]]);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});

	test("lets a refund below the balance through", async () => {
		const redis = await record([["Utility Account", 5_000_000]]);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});

	test("treats an overdrawn account as a shortfall", async () => {
		const redis = await record([["Utility Account", -154_000]]);

		await expect(
			findRefundBalanceShortfall(redis, { amount: 100, options: undefined }),
		).resolves.toMatchObject({ available: -154_000 });
	});

	test("ignores a read older than the maximum age", async () => {
		const redis = await record(
			[["Utility Account", 0]],
			REFUND_BALANCE_MAX_AGE_MS + 1,
		);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});

	test("still uses a read exactly at the maximum age", async () => {
		const redis = await record(
			[["Utility Account", 0]],
			REFUND_BALANCE_MAX_AGE_MS,
		);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.not.toBeNull();
	});

	test("ignores the other accounts", async () => {
		const redis = await record([
			["Working Account", 0],
			["Utility Account", 5_000_000],
		]);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});

	test("uses the Working Account for a till", async () => {
		const redis = await record([
			["Working Account", 10],
			["Utility Account", 5_000_000],
		]);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: {
					transactionType: "till",
					tillNumber: "123456",
					callbackSourceIps: [],
				},
			}),
		).resolves.toMatchObject({ account: "Working Account", available: 10 });
	});

	test("ignores an account in another currency", async () => {
		const redis = await record([["Utility Account", 0, "USD"]]);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});

	test("knows nothing when no balance was read", async () => {
		const { redis } = redisStub();

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});

	test("does not read the balance of the b2c app", async () => {
		const { redis } = redisStub();
		await recordLastAccountBalance(
			redis,
			"b2c",
			parsed([["Utility Account", 0]]),
		);

		await expect(
			findRefundBalanceShortfall(redis, {
				amount: 100_000,
				options: undefined,
			}),
		).resolves.toBeNull();
	});
});

describe("recording from the shared callback route", () => {
	const result = (overrides?: {
		ResultType?: number;
		ResultCode?: number;
	}) => ({
		Result: {
			ResultType: 0,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			OriginatorConversationID: "oc-1",
			ConversationID: "AG_1",
			TransactionID: "QBL0000000",
			ResultParameters: {
				ResultParameter: [
					{
						Key: "AccountBalance",
						Value:
							"Utility Account|KES|1500.00|1500.00|0.00|0.00&Working Account|KES|20.00|20.00|0.00|0.00",
					},
				],
			},
			...overrides,
		},
	});

	const setup = (app: "primary" | "b2c" = "primary") => {
		const { redis, store } = redisStub();
		store.set(issuedRequestKey("oc-1"), {
			kind: "account_balance",
			conversation_id: "AG_1",
			app,
		});
		// SAFETY: processDarajaCallback only accesses internalAdapter.createEvent and options.redis for matched account balance results.
		const context = {
			internalAdapter: { createEvent: async () => ({ id: "evt_1" }) },
			options: { redis },
		} as never;
		return { context, redis };
	};

	test("stores the accounts of a matched final Result under its app", async () => {
		const { context, redis } = setup("b2c");

		await processDarajaCallback(context, result());

		await expect(findLastAccountBalance(redis, "b2c")).resolves.toMatchObject({
			accounts: [
				{ name: "Utility Account", available: 150_000 },
				{ name: "Working Account", available: 2_000 },
			],
		});
		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});

	test("stores nothing for an interim Result", async () => {
		const { context, redis } = setup();

		await processDarajaCallback(context, result({ ResultType: 1 }));

		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});

	test("stores nothing for a failed Result", async () => {
		const { context, redis } = setup();

		await processDarajaCallback(context, result({ ResultCode: 2001 }));

		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});

	test("stores nothing for a Result whose ConversationID differs", async () => {
		const { redis, store } = redisStub();
		store.set(issuedRequestKey("oc-1"), {
			kind: "account_balance",
			conversation_id: "AG_other",
		});

		// SAFETY: processDarajaCallback only accesses options.redis when ConversationID mismatches.
		await processDarajaCallback({ options: { redis } } as never, result());

		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});

	test("stores nothing for an ID that was never issued", async () => {
		const { redis } = redisStub();
		// SAFETY: processDarajaCallback only accesses these internalAdapter, internalQueues, and options.redis members for unissued results.
		const context = {
			internalAdapter: {
				findRefundByProviderReference: async () => null,
				findRefundById: async () => null,
				findTransactionByProviderReference: async () => null,
				findProviderEventRecord: async () => null,
				updateTransactionStatusIfCurrent: async () => null,
				createProviderEventRecord: async () => null,
			},
			internalQueues: { payment: { add: async () => ({ id: "job" }) } },
			options: { redis },
		} as never;

		await processDarajaCallback(context, result());

		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});
});
