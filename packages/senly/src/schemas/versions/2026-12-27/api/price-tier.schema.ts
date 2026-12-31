import * as z from "zod";

import * as previous from "../../2026-11-26/api/price-tier.schema";
import {
	priceTierCurrencyOptionSchema,
	priceTierCurrencyOptionResponseSchema,
} from "../../2026-11-26/api/price-tier.schema";
import { publishedCurrencySchema } from "./published-currency";

export const priceTierCurrencyOptionsSchema = z.partialRecord(
	publishedCurrencySchema,
	priceTierCurrencyOptionSchema,
);

export const priceTierCurrencyOptionsResponseSchema = z.partialRecord(
	publishedCurrencySchema,
	priceTierCurrencyOptionResponseSchema,
);

export const priceTierCreateRequestSchema =
	previous.priceTierCreateRequestSchema.extend({
		currency_options: priceTierCurrencyOptionsSchema.optional(),
	});

export const priceTierResponseSchema = previous.priceTierResponseSchema.extend({
	currency_options: priceTierCurrencyOptionsResponseSchema.default({}),
});

export const priceTierListResponseSchema =
	previous.priceTierListResponseSchema.extend({
		data: z.array(priceTierResponseSchema),
	});

export type PriceTierCreateRequest = z.infer<
	typeof priceTierCreateRequestSchema
>;

export type PriceTierResponse = z.infer<typeof priceTierResponseSchema>;

export type PriceTierListResponse = z.infer<typeof priceTierListResponseSchema>;
