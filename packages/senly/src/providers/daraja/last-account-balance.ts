import * as z from "zod";

import { realClock } from "@/core/context/clock";
import type { RedisClient } from "@/core/types/redis";

import { DARAJA_APPS, type DarajaApp, darajaAppShortCode } from "./apps";
import { type DarajaOptions, darajaSettings } from "./settings";
import type { ParsedAccountBalanceResult, ParsedB2CResult } from "./types";

const LAST_BALANCE_TTL_MS = 24 * 60 * 60_000;

export const REFUND_BALANCE_MAX_AGE_MS = 15 * 60_000;

const lastBalanceSchema = z.object({
	app: z.enum(DARAJA_APPS),
	recorded_at: z.number().int(),
	completed_at: z.number().int().optional(),
	accounts: z.array(
		z.object({
			name: z.string(),
			currency: z.string(),
			available: z.number().int(),
		}),
	),
});

export type LastAccountBalance = z.infer<typeof lastBalanceSchema>;

const lastBalanceKey = (app: DarajaApp) =>
	`provider:daraja:account_balance:${app}`;

export const recordLastAccountBalance = async (
	redis: Pick<RedisClient, "set">,
	app: DarajaApp,
	result: {
		completed_at?: number;
		accounts: Pick<
			ParsedAccountBalanceResult["accounts"][number],
			"name" | "currency" | "available"
		>[];
	},
): Promise<LastAccountBalance> => {
	const stored: LastAccountBalance = {
		app,
		recorded_at: realClock.now().getTime(),
		...(result.completed_at === undefined
			? {}
			: { completed_at: result.completed_at }),
		accounts: result.accounts.map(({ name, currency, available }) => ({
			name,
			currency,
			available,
		})),
	};
	await redis.set<LastAccountBalance>(
		lastBalanceKey(app),
		stored,
		LAST_BALANCE_TTL_MS,
	);
	return stored;
};

export const findLastAccountBalance = async (
	redis: Pick<RedisClient, "get">,
	app: DarajaApp,
): Promise<LastAccountBalance | null> => {
	const parsed = lastBalanceSchema.safeParse(
		await redis.get<unknown>(lastBalanceKey(app)),
	);
	return parsed.success ? parsed.data : null;
};

export const refundFundingAccount = (options: DarajaOptions | undefined) =>
	options?.transactionType === "till" ? "Working Account" : "Utility Account";

export type BalanceShortfall = {
	account: string;
	available: number;
	recorded_at: number;
};

export const findRefundBalanceShortfall = async (
	redis: Pick<RedisClient, "get">,
	input: { amount: number; options: DarajaOptions | undefined },
): Promise<BalanceShortfall | null> => {
	const last = await findLastAccountBalance(redis, "primary");
	if (!last) return null;
	if (
		realClock.now().getTime() - last.recorded_at >
		REFUND_BALANCE_MAX_AGE_MS
	) {
		return null;
	}
	const account = refundFundingAccount(input.options);
	const funding = last.accounts.find(
		(candidate) => candidate.name === account && candidate.currency === "KES",
	);
	if (!funding || funding.available >= input.amount) return null;
	return {
		account,
		available: funding.available,
		recorded_at: last.recorded_at,
	};
};

export const PAYOUT_FUNDING_ACCOUNT = "Utility Account";

const B2C_RESULT_ACCOUNTS = [
	["Utility Account", "utility_account_funds"],
	["Working Account", "working_account_funds"],
	["Charges Paid Account", "charges_paid_account_funds"],
] as const;

export const recordB2CAccountFunds = async (
	redis: Pick<RedisClient, "get" | "set">,
	funds: Pick<
		ParsedB2CResult,
		| "completed_at"
		| "utility_account_funds"
		| "working_account_funds"
		| "charges_paid_account_funds"
	>,
): Promise<LastAccountBalance | null> => {
	const reported = B2C_RESULT_ACCOUNTS.flatMap(([name, field]) => {
		const available = funds[field];
		return available === undefined
			? []
			: [{ name, currency: "KES", available }];
	});
	if (reported.length === 0) return null;
	const previous = await findLastAccountBalance(redis, "b2c");
	const reportedNames = new Set<string>(
		reported.map((account) => account.name),
	);
	return recordLastAccountBalance(redis, "b2c", {
		completed_at: funds.completed_at,
		accounts: [
			...(previous?.accounts ?? []).filter(
				(account) => !reportedNames.has(account.name),
			),
			...reported,
		],
	});
};

export const findPayoutBalanceShortfall = async (
	redis: Pick<RedisClient, "get">,
	input: { amount: number },
): Promise<BalanceShortfall | null> => {
	const settings = darajaSettings();
	const separateShortCode =
		settings !== null &&
		darajaAppShortCode(settings, "b2c") !==
			darajaAppShortCode(settings, "primary");
	const last =
		(await findLastAccountBalance(redis, "b2c")) ??
		(separateShortCode ? null : await findLastAccountBalance(redis, "primary"));
	if (!last) return null;
	if (
		realClock.now().getTime() - last.recorded_at >
		REFUND_BALANCE_MAX_AGE_MS
	) {
		return null;
	}
	const funding = last.accounts.find(
		(candidate) =>
			candidate.name === PAYOUT_FUNDING_ACCOUNT && candidate.currency === "KES",
	);
	if (!funding || funding.available >= input.amount) return null;
	return {
		account: PAYOUT_FUNDING_ACCOUNT,
		available: funding.available,
		recorded_at: last.recorded_at,
	};
};
