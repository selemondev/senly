import { Discount, DiscountDuration } from "@senly/shared";
import * as z from "zod";

import {
	discountValueColumns,
	hasAtMostTwoDecimals,
} from "@/core/utils/basis-points";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

import { PUBLISHED_CURRENCY } from "./published-currency";

const DiscountTypeSchema = z.enum(Discount);
const DiscountDurationSchema = z.enum(DiscountDuration);
const MetadataSchema = metadataSchema;
const DiscountIdSchema = publicIdSchema("di");
const ProductIdSchema = publicIdSchema("prod");
const PriceIdSchema = publicIdSchema("price");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();
const ColumnIntegerSchema = z.number().int().max(2_147_483_647);
const DiscountIdRequestSchema = z.object({
	id: DiscountIdSchema,
});

export const discountCreateRequestSchema = z
	.object({
		code: z.string().min(1).max(50),
		name: z.string().max(255).optional(),
		description: z.string().optional(),
		type: DiscountTypeSchema.default(Discount.FIXED_AMOUNT),
		value: z.number().positive().max(2_147_483_647),
		minimum_amount: ColumnIntegerSchema.min(0),
		maximum_discount_amount: ColumnIntegerSchema.min(0),
		max_uses: ColumnIntegerSchema.positive().optional(),
		max_uses_per_customer: ColumnIntegerSchema.positive().default(1),
		duration: DiscountDurationSchema.default(DiscountDuration.ONCE),
		duration_in_months: ColumnIntegerSchema.positive().optional(),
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
	.refine(
		(data) =>
			data.type !== Discount.PERCENTAGE ||
			(data.value >= 0.01 &&
				data.value <= 100 &&
				hasAtMostTwoDecimals(data.value)),
		{
			message:
				"Percentage discount value must be between 0.01 and 100 with at most two decimals",
		},
	)
	.refine(
		(data) => data.type === Discount.PERCENTAGE || Number.isInteger(data.value),
		{ message: "Fixed amount discount value must be a whole number" },
	)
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
		active: queryBooleanSchema.optional(),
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
	value: z.number(),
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

export const discountCreateColumns = (input: {
	type: string;
	value: number;
	minimum_amount: number;
	maximum_discount_amount: number;
}) => {
	const valueColumns = discountValueColumns(input.type, input.value);
	const holdsAmount =
		input.type === Discount.FIXED_AMOUNT ||
		input.minimum_amount > 0 ||
		input.maximum_discount_amount > 0;
	return {
		...valueColumns,
		currency: holdsAmount ? PUBLISHED_CURRENCY : null,
	};
};
