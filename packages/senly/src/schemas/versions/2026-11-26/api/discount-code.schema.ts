import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const DiscountCodeIdSchema = publicIdSchema("dc");
const DiscountIdSchema = publicIdSchema("di");
const CustomerIdSchema = publicIdSchema("cus");

export const discountCodeBatchParamsSchema = z.object({
	id: DiscountIdSchema,
});

export const discountCodeBatchCreateRequestSchema = z.object({
	count: z.number().int().min(1).max(1000),
	max_uses: z
		.number()
		.int()
		.min(1)
		.max(1_000_000)
		.default(1)
		.describe("Uses allowed for each code."),
	customer_id: CustomerIdSchema.optional().describe(
		"Limits every code in the batch to this customer.",
	),
	prefix: z
		.string()
		.regex(/^[A-Za-z0-9]{1,16}$/, "Expected 1 to 16 letters or digits")
		.optional()
		.describe(
			"Letters or digits placed before the random part, as PREFIX-XXXXXXXXXX.",
		),
});

export const discountCodeListRequestSchema = z.object({
	limit: z.coerce.number().int().positive().max(100).default(10),
	starting_after: DiscountCodeIdSchema.optional(),
});

export const discountCodeResponseSchema = z.object({
	id: DiscountCodeIdSchema,
	object: z.literal("discount_code"),
	discount_id: DiscountIdSchema,
	code: z.string(),
	max_uses: z.number().int(),
	times_used: z.number().int(),
	customer_id: CustomerIdSchema.nullable(),
	created_at: z.number().int(),
});

export const discountCodeBatchResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(discountCodeResponseSchema),
	has_more: z.literal(false),
	url: z.string(),
});

export const discountCodeListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(discountCodeResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type DiscountCodeBatchCreateRequest = z.infer<
	typeof discountCodeBatchCreateRequestSchema
>;
export type DiscountCodeListRequest = z.infer<
	typeof discountCodeListRequestSchema
>;
export type DiscountCodeResponse = z.infer<typeof discountCodeResponseSchema>;
export type DiscountCodeBatchResponse = z.infer<
	typeof discountCodeBatchResponseSchema
>;
export type DiscountCodeListResponse = z.infer<
	typeof discountCodeListResponseSchema
>;
