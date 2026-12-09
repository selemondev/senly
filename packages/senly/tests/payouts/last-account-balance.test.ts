import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
	findLastAccountBalance,
	findPayoutBalanceShortfall,
	PAYOUT_FUNDING_ACCOUNT,
	REFUND_BALANCE_MAX_AGE_MS,
	recordB2CAccountFunds,
} from "@/core/providers/daraja/last-account-balance";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";

const NOW = new Date("2030-01-01T12:00:00.000Z");

const redisStub = () => {
	const store = new Map<string, unknown>();
	return {
		store,
		redis: {
			get: async <T>(key: string): Promise<T | null> => {
				// SAFETY: callers read back the exact type previously stored under key.
				return (store.get(key) ?? null) as T | null;
			},
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		},
	};
};

const seed = (
	store: Map<string, unknown>,
	app: "primary" | "b2c",
	recordedAt: number,
	accounts: Array<{ name: string; currency: string; available: number }>,
) =>
	store.set(`provider:daraja:account_balance:${app}`, {
		app,
		recorded_at: recordedAt,
		accounts,
	});

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	stubDarajaCollectEnv("174379");
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe("recordB2CAccountFunds", () => {
	test("records only the accounts a B2C Result reports, under the b2c app", async () => {
		const { redis } = redisStub();

		const recorded = await recordB2CAccountFunds(redis, {
			completed_at: 1_700_000_000_000,
			utility_account_funds: 150_050,
			working_account_funds: undefined,
			charges_paid_account_funds: -300,
		});

		expect(recorded).toEqual({
			app: "b2c",
			recorded_at: NOW.getTime(),
			completed_at: 1_700_000_000_000,
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 150_050 },
				{ name: "Charges Paid Account", currency: "KES", available: -300 },
			],
		});
		await expect(findLastAccountBalance(redis, "b2c")).resolves.toEqual(
			recorded,
		);
		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});

	test("records nothing when the Result reports no account funds", async () => {
		const { redis, store } = redisStub();

		await expect(
			recordB2CAccountFunds(redis, {
				completed_at: undefined,
				utility_account_funds: undefined,
				working_account_funds: undefined,
				charges_paid_account_funds: undefined,
			}),
		).resolves.toBeNull();
		expect(store.size).toBe(0);
	});

	test("replaces a reported account and keeps the accounts the Result left out", async () => {
		const { redis, store } = redisStub();
		seed(store, "primary", NOW.getTime(), []);
		store.set("provider:daraja:account_balance:b2c", {
			app: "b2c",
			recorded_at: NOW.getTime() - 60_000,
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 900_000 },
				{ name: "Working Account", currency: "KES", available: 40_000 },
			],
		});

		const recorded = await recordB2CAccountFunds(redis, {
			completed_at: undefined,
			utility_account_funds: 500_000,
			working_account_funds: undefined,
			charges_paid_account_funds: 12_000,
		});

		expect(recorded?.accounts).toEqual([
			{ name: "Working Account", currency: "KES", available: 40_000 },
			{ name: "Utility Account", currency: "KES", available: 500_000 },
			{ name: "Charges Paid Account", currency: "KES", available: 12_000 },
		]);
		expect(recorded?.recorded_at).toBe(NOW.getTime());
	});

	test("accepts a zero balance as a reported account", async () => {
		const { redis } = redisStub();

		const recorded = await recordB2CAccountFunds(redis, {
			completed_at: undefined,
			utility_account_funds: 0,
			working_account_funds: undefined,
			charges_paid_account_funds: undefined,
		});

		expect(recorded?.accounts).toEqual([
			{ name: "Utility Account", currency: "KES", available: 0 },
		]);
	});
});

describe("findPayoutBalanceShortfall", () => {
	const funding = (available: number, currency = "KES") => [
		{ name: PAYOUT_FUNDING_ACCOUNT, currency, available },
	];

	test("returns null when no balance was ever read", async () => {
		const { redis } = redisStub();
		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100 }),
		).resolves.toBeNull();
	});

	test("reports the Utility Account when it holds less than the payout", async () => {
		const { redis, store } = redisStub();
		const recordedAt = NOW.getTime() - 60_000;
		seed(store, "b2c", recordedAt, funding(99_999));

		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toEqual({
			account: "Utility Account",
			available: 99_999,
			recorded_at: recordedAt,
		});
	});

	test("passes when the available funds equal or exceed the amount", async () => {
		const { redis, store } = redisStub();
		seed(store, "b2c", NOW.getTime(), funding(100_000));

		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toBeNull();
		await expect(
			findPayoutBalanceShortfall(redis, { amount: 99_900 }),
		).resolves.toBeNull();
	});

	test("ignores a reading older than the maximum age and honours one exactly at it", async () => {
		const { redis, store } = redisStub();
		seed(
			store,
			"b2c",
			NOW.getTime() - REFUND_BALANCE_MAX_AGE_MS - 1,
			funding(1),
		);
		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toBeNull();

		seed(store, "b2c", NOW.getTime() - REFUND_BALANCE_MAX_AGE_MS, funding(1));
		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toMatchObject({ available: 1 });
	});

	test("ignores a reading in a currency other than KES and a missing Utility Account", async () => {
		const { redis, store } = redisStub();
		seed(store, "b2c", NOW.getTime(), funding(1, "USD"));
		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toBeNull();

		seed(store, "b2c", NOW.getTime(), [
			{ name: "Working Account", currency: "KES", available: 1 },
		]);
		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toBeNull();
	});

	test("falls back to the primary app's reading when B2C shares the primary short code", async () => {
		const { redis, store } = redisStub();
		seed(store, "primary", NOW.getTime(), funding(500));

		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toMatchObject({ account: "Utility Account", available: 500 });
	});

	test("does not fall back to the primary app's reading when B2C has its own short code", async () => {
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "600998");
		vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
		const { redis, store } = redisStub();
		seed(store, "primary", NOW.getTime(), funding(500));

		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toBeNull();
	});

	test("prefers the b2c reading over the primary one", async () => {
		const { redis, store } = redisStub();
		seed(store, "primary", NOW.getTime(), funding(1));
		seed(store, "b2c", NOW.getTime(), funding(200_000));

		await expect(
			findPayoutBalanceShortfall(redis, { amount: 100_000 }),
		).resolves.toBeNull();
	});
});
