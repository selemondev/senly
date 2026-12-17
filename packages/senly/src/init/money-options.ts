import { SenlyError } from "@senly/errors";
import { type Currency, isCurrency, type Money } from "@senly/shared";
import * as z from "zod";

import type { SenlyOptions } from "../types/init";

const moneyListSchema = z.array(z.unknown());
const moneyEntrySchema = z.object({
	amount: z.unknown(),
	currency: z.unknown(),
});
const currencySchema = z.string().refine(isCurrency);
const positiveMinorUnitsSchema = z
	.number()
	.refine((amount) => Number.isSafeInteger(amount) && amount > 0);

const validateMoneyList = (
	optionName: string,
	value: readonly Money<Currency>[] | undefined,
): ReadonlyMap<Currency, number> => {
	const resolved = new Map<Currency, number>();
	if (value === undefined) return resolved;
	const list = moneyListSchema.safeParse(value);
	if (!list.success) {
		throw new SenlyError(
			`${optionName} must be a list of [{ amount, currency }] entries, one per currency; got ${JSON.stringify(value)}.`,
		);
	}
	for (let index = 0; index < list.data.length; index += 1) {
		const entry = moneyEntrySchema.safeParse(list.data[index]);
		if (!entry.success) {
			throw new SenlyError(
				`${optionName}[${index}] must be an { amount, currency } entry (expected [{ amount, currency }]).`,
			);
		}
		const currency = currencySchema.safeParse(entry.data.currency);
		if (!currency.success) {
			throw new SenlyError(
				`${optionName}[${index}].currency must be a supported three-letter currency code; got ${JSON.stringify(entry.data.currency)}.`,
			);
		}
		const amount = positiveMinorUnitsSchema.safeParse(entry.data.amount);
		if (!amount.success) {
			throw new SenlyError(
				`${optionName}[${index}].amount for ${currency.data} must be a positive integer of minor units; got ${JSON.stringify(entry.data.amount)}.`,
			);
		}
		if (resolved.has(currency.data)) {
			throw new SenlyError(
				`${optionName} has more than one entry for ${currency.data}; list at most one { amount, currency } entry per currency.`,
			);
		}
		resolved.set(currency.data, amount.data);
	}
	return resolved;
};

export const validateMoneyOptions = (
	options: Pick<SenlyOptions, "invoices" | "payouts">,
): void => {
	validateMoneyList(
		"invoices.minimumPartialPayment",
		options.invoices?.minimumPartialPayment,
	);
	validateMoneyList("payouts.maxAmount", options.payouts?.maxAmount);
	validateMoneyList("payouts.dailyLimit", options.payouts?.dailyLimit);
};

export const moneyOptionForCurrency = (
	entries: readonly Money<Currency>[] | undefined,
	currency: Currency,
): number | undefined =>
	entries?.find((entry) => entry.currency === currency)?.amount;
