/**
 * Refactor notes:
 * - Reused the shared quantity schema across create and response payloads.
 * - Kept the validation contract unchanged.
 */
import * as z from "zod";
import { publicIdSchema } from "@/core/utils/public-id";

const CheckoutSessionIdSchema = publicIdSchema("cs");
const PriceIdSchema = publicIdSchema("price");
const QuantitySchema = z.number().int();

export const checkoutSessionLineItemCreateRequestSchema = z.object({
	price_id: PriceIdSchema,
	quantity: QuantitySchema.positive().default(1),
});

export const checkoutSessionLineItemListRequestSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: z.coerce.number().int().positive().optional(),
		ending_before: z.coerce.number().int().positive().optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const checkoutSessionLineItemResponseSchema = z.object({
	id: z.number().int(),
	object: z.literal("checkout_session_line_item"),
	session_id: CheckoutSessionIdSchema,
	price_id: PriceIdSchema,
	quantity: QuantitySchema,
	created_at: z.number().int(),
});

export const checkoutSessionLineItemListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(checkoutSessionLineItemResponseSchema),
	session_id: CheckoutSessionIdSchema,
	has_more: z.boolean(),
	url: z.string(),
});

export type CheckoutSessionLineItemCreateRequest = z.infer<
	typeof checkoutSessionLineItemCreateRequestSchema
>;
export type CheckoutSessionLineItemListRequest = z.infer<
	typeof checkoutSessionLineItemListRequestSchema
>;
export type CheckoutSessionLineItemResponse = z.infer<
	typeof checkoutSessionLineItemResponseSchema
>;
export type CheckoutSessionLineItemListResponse = z.infer<
	typeof checkoutSessionLineItemListResponseSchema
>;
