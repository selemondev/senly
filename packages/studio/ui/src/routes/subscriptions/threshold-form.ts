import type { Currency } from "@senly/shared";

import { publishedCurrencySchema } from "../../../../src/lanes/domain/contract";
import {
	amountExample,
	amountLimit,
	INTEGER_MAX,
	majorText,
	toMinorUnits,
} from "../../lib/money-input";

export const thresholdCurrency = (code: string | undefined): Currency | null =>
	publishedCurrencySchema.safeParse(code?.trim().toUpperCase()).data ?? null;

export const thresholdVerdict = (
	amount: string,
	currency: Currency,
):
	| { state: "invalid"; errors: string }
	| { state: "ready"; amountGte: number | null } => {
	const text = amount.trim();
	if (text === "") return { state: "ready", amountGte: null };
	const amountGte = toMinorUnits(text, currency);
	if (amountGte === null || amountGte === 0 || amountGte > INTEGER_MAX) {
		return {
			state: "invalid",
			errors: `Enter an amount from ${majorText(1, currency)} to ${amountLimit(currency)}, such as ${amountExample(1000, currency)}.`,
		};
	}
	return { state: "ready", amountGte };
};
