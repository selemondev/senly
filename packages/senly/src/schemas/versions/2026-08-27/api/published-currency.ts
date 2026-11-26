import { Currency } from "@senly/shared";
import * as z from "zod";

export const PUBLISHED_CURRENCY = Currency.KES;

export const publishedCurrencySchema = z.enum([PUBLISHED_CURRENCY]);
