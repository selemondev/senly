import * as z from "zod";

import { realClock } from "@/core/context/clock";
import type { DarajaOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";

import { DARAJA_APPS, type DarajaApp } from "./apps";
import type { ParsedAccountBalanceResult } from "./types";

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

const lastBalanceKey = (app: DarajaApp) => `daraja:account_balance:${app}`;

export const recordLastAccountBalance = async (
	redis: Pick<RedisClient, "set">,
	app: DarajaApp,
	result: ParsedAccountBalanceResult,
) => {
	await redis.set<LastAccountBalance>(
		lastBalanceKey(app),
		{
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
		},
		LAST_BALANCE_TTL_MS,
	);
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
