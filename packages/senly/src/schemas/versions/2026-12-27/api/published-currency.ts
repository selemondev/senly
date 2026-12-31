import {
	CURRENCIES_2026_12_27 as Currency,
	DEFAULT_CURRENCY,
} from "@senly/shared";
import * as z from "zod";

export const PUBLISHED_CURRENCIES = Object.freeze(Object.values(Currency));
export const PUBLISHED_CURRENCY = DEFAULT_CURRENCY;
export const publishedCurrencySchema = z.enum(Currency);

export type PublishedCurrency = z.infer<typeof publishedCurrencySchema>;
export const parsePublishedCurrency = (value: string): PublishedCurrency =>
	publishedCurrencySchema.parse(value);
