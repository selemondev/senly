import { CURRENCIES_2026_11_26 } from "@senly/shared";
import * as z from "zod";

export const PUBLISHED_CURRENCIES = CURRENCIES_2026_11_26;
export const PUBLISHED_CURRENCY = PUBLISHED_CURRENCIES[0];

export const publishedCurrencySchema = z.enum(PUBLISHED_CURRENCIES);

export type PublishedCurrency = z.infer<typeof publishedCurrencySchema>;
export const parsePublishedCurrency = (value: string): PublishedCurrency =>
	publishedCurrencySchema.parse(value);
