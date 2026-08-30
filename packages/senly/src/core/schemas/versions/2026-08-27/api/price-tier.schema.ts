/**
 * Refactor notes:
 * - Reused shared integer schemas across price-tier payloads.
 * - Kept the validation contract unchanged.
 */
import * as z from "zod";
import { publicIdSchema } from "@/core/utils/public-id";

const PriceIdSchema = publicIdSchema("price");
const IntegerSchema = z.number().int();
const PositiveIntegerSchema = IntegerSchema.positive();
const NonNegativeIntegerSchema = IntegerSchema.min(0);

export const priceTierCreateRequestSchema = z.object({
	up_to: PositiveIntegerSchema.nullable(),
	unit_amount: NonNegativeIntegerSchema,
	flat_amount: NonNegativeIntegerSchema.default(0),
});

export const priceTierResponseSchema = z.object({
	id: IntegerSchema,
	object: z.literal("price_tier"),
	price_id: PriceIdSchema,
	up_to: IntegerSchema.nullable(),
	unit_amount: IntegerSchema,
	flat_amount: IntegerSchema,
	created_at: IntegerSchema,
});

export const priceTierListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(priceTierResponseSchema),
	price_id: PriceIdSchema,
});

export type PriceTierCreateRequest = z.infer<
	typeof priceTierCreateRequestSchema
>;
export type PriceTierResponse = z.infer<typeof priceTierResponseSchema>;
export type PriceTierListResponse = z.infer<typeof priceTierListResponseSchema>;
