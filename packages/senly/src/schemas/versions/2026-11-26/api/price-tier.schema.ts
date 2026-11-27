import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";

const PriceIdSchema = publicIdSchema("price");
const IntegerSchema = z.number().int();
const ColumnIntegerSchema = IntegerSchema.max(2_147_483_647);
const PositiveIntegerSchema = ColumnIntegerSchema.positive();
const NonNegativeAmountSchema = IntegerSchema.min(0);

export const priceTierCurrencyOptionSchema = z.object({
	unit_amount: NonNegativeAmountSchema,
	flat_amount: NonNegativeAmountSchema.default(0),
});

export const priceTierCurrencyOptionsSchema = z.partialRecord(
	publishedCurrencySchema,
	priceTierCurrencyOptionSchema,
);

export const priceTierCurrencyOptionResponseSchema = z.object({
	unit_amount: IntegerSchema,
	flat_amount: IntegerSchema,
});

export const priceTierCurrencyOptionsResponseSchema = z.partialRecord(
	publishedCurrencySchema,
	priceTierCurrencyOptionResponseSchema,
);

export const priceTierPriceRequestSchema = z.object({
	price_id: PriceIdSchema,
});

export const priceTierListRequestSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: z.coerce.number().int().positive().optional(),
		ending_before: z.coerce.number().int().positive().optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const priceTierCreateRequestSchema = z.object({
	up_to: PositiveIntegerSchema.nullable(),
	unit_amount: NonNegativeAmountSchema,
	flat_amount: NonNegativeAmountSchema.default(0),
	currency_options: priceTierCurrencyOptionsSchema.optional(),
});

export const priceTierResponseSchema = z.object({
	id: IntegerSchema,
	object: z.literal("price_tier"),
	price_id: PriceIdSchema,
	up_to: IntegerSchema.nullable(),
	unit_amount: IntegerSchema,
	flat_amount: IntegerSchema,
	currency_options: priceTierCurrencyOptionsResponseSchema.default({}),
	created_at: IntegerSchema,
});

export const priceTierListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(priceTierResponseSchema),
	price_id: PriceIdSchema,
	has_more: z.boolean(),
});

export type PriceTierCreateRequest = z.infer<
	typeof priceTierCreateRequestSchema
>;
export type PriceTierResponse = z.infer<typeof priceTierResponseSchema>;
export type PriceTierListRequest = z.infer<typeof priceTierListRequestSchema>;
export type PriceTierListResponse = z.infer<typeof priceTierListResponseSchema>;
