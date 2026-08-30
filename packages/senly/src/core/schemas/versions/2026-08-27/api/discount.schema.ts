/**
 * Refactor notes:
 * - Reused shared ID request and timestamp integer schemas across discount payloads.
 * - Kept the validation contract unchanged.
 */

import { Discount, DiscountDuration } from "@senly/shared";
import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const DiscountTypeSchema = z.enum(Discount);
const DiscountDurationSchema = z.enum(DiscountDuration);
const MetadataSchema = metadataSchema;
const DiscountIdSchema = publicIdSchema("di");
const ProductIdSchema = publicIdSchema("prod");
const PriceIdSchema = publicIdSchema("price");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();
const DiscountIdRequestSchema = z.object({
	id: DiscountIdSchema,
});

// NB
// times_redeemed and valid in response are computed fields, you calculate them from discount_redemptions table and current time vs expires_at
// product_ids, price_ids, customer_ids in create request populate the junction tables (discount_products, discount_prices, discount_customers)
// Update schema limits mutable fields — code, type, value shouldn't change after creation (would break existing redemptions)
export const discountCreateRequestSchema = z
	.object({
		code: z.string().min(1).max(50),
		name: z.string().max(255).optional(),
		description: z.string().optional(),
		type: DiscountTypeSchema.default(Discount.FIXED_AMOUNT),
		value: z.number().int().positive(),
		minimum_amount: z.number().int().min(0),
		maximum_discount_amount: z.number().int().min(0),
		max_uses: z.number().int().positive().optional(),
		max_uses_per_customer: z.number().int().positive().default(1),
		duration: DiscountDurationSchema.default(DiscountDuration.ONCE),
		duration_in_months: z.number().int().positive().optional(),
		starts_at: TimestampSchema.optional(),
		expires_at: TimestampSchema.optional(),
		applies_to_all_products: z.boolean().default(false),
		applies_to_all_prices: z.boolean().default(false),
		applies_to_all_customers: z.boolean().default(true),
		first_time_customer_only: z.boolean().default(false),
		product_ids: z.array(ProductIdSchema).optional(),
		price_ids: z.array(PriceIdSchema).optional(),
		customer_ids: z.array(CustomerIdSchema).optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => data.type !== Discount.PERCENTAGE || data.value <= 100, {
		message: "Percentage discount value must be between 1 and 100",
	})
	.refine(
		(data) =>
			data.duration !== DiscountDuration.REPEATING || data.duration_in_months,
		{ message: "duration_in_months required when duration is REPEATING" },
	)
	.refine(
		(data) =>
			!data.starts_at || !data.expires_at || data.starts_at < data.expires_at,
		{ message: "starts_at must be before expires_at" },
	);

export const discountRetrieveRequestSchema = DiscountIdRequestSchema;

export const discountUpdateRequestSchema = z
	.object({
		name: z.string().max(255).optional(),
		description: z.string().nullable().optional(),
		active: z.boolean().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const discountDeleteRequestSchema = DiscountIdRequestSchema;

export const discountListRequestSchema = z
	.object({
		code: z.string().optional(),
		active: z.boolean().optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: DiscountIdSchema.optional(),
		ending_before: DiscountIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const discountResponseSchema = z.object({
	id: DiscountIdSchema,
	object: z.literal("discount"),
	code: z.string(),
	name: z.string().nullable(),
	description: z.string().nullable(),
	type: DiscountTypeSchema,
	value: z.number().int(),
	minimum_amount: z.number().int(),
	maximum_discount_amount: z.number().int(),
	max_uses: z.number().int().nullable(),
	max_uses_per_customer: z.number().int(),
	times_redeemed: z.number().int(),
	duration: DiscountDurationSchema,
	duration_in_months: z.number().int().nullable(),
	starts_at: TimestampSchema.nullable(),
	expires_at: TimestampSchema.nullable(),
	applies_to_all_products: z.boolean(),
	applies_to_all_prices: z.boolean(),
	applies_to_all_customers: z.boolean(),
	first_time_customer_only: z.boolean(),
	active: z.boolean(),
	valid: z.boolean(),
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const discountListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(discountResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const discountDeleteResponseSchema = z.object({
	id: DiscountIdSchema,
	object: z.literal("discount"),
	deleted: z.literal(true),
});

export type DiscountCreateRequest = z.infer<typeof discountCreateRequestSchema>;
export type DiscountRetrieveRequest = z.infer<
	typeof discountRetrieveRequestSchema
>;
export type DiscountUpdateRequest = z.infer<typeof discountUpdateRequestSchema>;
export type DiscountDeleteRequest = z.infer<typeof discountDeleteRequestSchema>;
export type DiscountListRequest = z.infer<typeof discountListRequestSchema>;
export type DiscountResponse = z.infer<typeof discountResponseSchema>;
export type DiscountListResponse = z.infer<typeof discountListResponseSchema>;
export type DiscountDeleteResponse = z.infer<
	typeof discountDeleteResponseSchema
>;
