import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const DiscountRedemptionIdSchema = publicIdSchema("dr");
const DiscountIdSchema = publicIdSchema("di");
const DiscountCodeIdSchema = publicIdSchema("dc");
const CustomerIdSchema = publicIdSchema("cus");
const InvoiceIdSchema = publicIdSchema("in");
const SubscriptionIdSchema = publicIdSchema("sub");
const IntegerSchema = z.number().int();

export const discountRedemptionRetrieveRequestSchema = z.object({
	id: DiscountRedemptionIdSchema,
});

export const discountRedemptionListRequestSchema = z
	.object({
		discount_id: DiscountIdSchema.optional(),
		customer_id: CustomerIdSchema.optional(),
		invoice_id: InvoiceIdSchema.optional(),
		subscription_id: SubscriptionIdSchema.optional(),
		discount_code_id: DiscountCodeIdSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: DiscountRedemptionIdSchema.optional(),
		ending_before: DiscountRedemptionIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const discountRedemptionResponseSchema = z.object({
	id: DiscountRedemptionIdSchema,
	object: z.literal("discount_redemption"),
	discount_id: DiscountIdSchema,
	customer_id: CustomerIdSchema,
	invoice_id: InvoiceIdSchema.nullable(),
	subscription_id: SubscriptionIdSchema.nullable(),
	discount_code_id: DiscountCodeIdSchema.nullable(),
	discount_amount: IntegerSchema,
	created_at: IntegerSchema,
});

export const discountRedemptionListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(discountRedemptionResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type DiscountRedemptionRetrieveRequest = z.infer<
	typeof discountRedemptionRetrieveRequestSchema
>;
export type DiscountRedemptionListRequest = z.infer<
	typeof discountRedemptionListRequestSchema
>;
export type DiscountRedemptionResponse = z.infer<
	typeof discountRedemptionResponseSchema
>;
export type DiscountRedemptionListResponse = z.infer<
	typeof discountRedemptionListResponseSchema
>;
