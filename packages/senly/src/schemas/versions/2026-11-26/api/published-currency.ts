import { Currency, DEFAULT_CURRENCY } from "@senly/shared";
import * as z from "zod";

export const PUBLISHED_CURRENCY: Currency = DEFAULT_CURRENCY;

export const PUBLISHED_CURRENCIES: readonly Currency[] =
	Object.values(Currency);

export const publishedCurrencySchema = z.enum(Currency);
