import { Discount, DiscountDuration } from "@senly/shared";
import * as z from "zod";

import {
	discountValueColumns,
	hasAtMostTwoDecimals,
} from "@/core/utils/basis-points";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

import { publishedCurrencySchema } from "./published-currency";

const DiscountTypeSchema = z.enum(Discount);
const DiscountDurationSchema = z.enum(DiscountDuration);
const MetadataSchema = metadataSchema;
const DiscountIdSchema = publicIdSchema("di");
const ProductIdSchema = publicIdSchema("prod");
const PriceIdSchema = publicIdSchema("price");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();
const ColumnIntegerSchema = z.number().int().max(2_147_483_647);
const NonNegativeAmountSchema = z.number().int().min(0);
const PositiveAmountSchema = z.number().int().positive();
const PercentOffSchema = z
	.number()
	.min(0.01)
	.max(100)
	.refine(hasAtMostTwoDecimals, {
		message:
			"percent_off must be between 0.01 and 100 with at most two decimals",
	});
const DiscountIdRequestSchema = z.object({
	id: DiscountIdSchema,
});

export const discountCurrencyOptionSchema = z.object({
	amount_off: PositiveAmountSchema.optional(),
	minimum_amount: NonNegativeAmountSchema.default(0),
	maximum_discount_amount: NonNegativeAmountSchema.default(0),
});

export const discountCurrencyOptionsSchema = z.partialRecord(
	publishedCurrencySchema,
	discountCurrencyOptionSchema,
);

export const discountCurrencyOptionResponseSchema = z.object({
	amount_off: z.number().int().nullable(),
	minimum_amount: z.number().int(),
	maximum_discount_amount: z.number().int(),
});

export const discountCurrencyOptionsResponseSchema = z.partialRecord(
	publishedCurrencySchema,
	discountCurrencyOptionResponseSchema,
);

export const discountCreateRequestSchema = z
	.object({
		code: z
			.string()
			.min(1)
			.max(50)
			.describe("Unique code customers can enter to apply this discount."),
		name: z
			.string()
			.max(255)
			.optional()
			.describe("Human-readable name for the discount."),
		description: z
			.string()
			.optional()
			.describe("Optional description of the discount."),
		type: DiscountTypeSchema.optional().describe(
			"Optional discount type matching percent_off (PERCENTAGE) or amount_off (FIXED_AMOUNT).",
		),
		percent_off: PercentOffSchema.optional().describe(
			"Percentage off from 0.01 to 100 with at most two decimals. Mutually exclusive with amount_off.",
		),
		amount_off: PositiveAmountSchema.optional().describe(
			"Fixed amount off in the smallest currency unit. Requires currency. Mutually exclusive with percent_off.",
		),
		currency: publishedCurrencySchema
			.optional()
			.describe(
				"Three-letter ISO currency code. Required when amount_off, minimum_amount > 0, or maximum_discount_amount > 0 is set.",
			),
		minimum_amount: NonNegativeAmountSchema.default(0).describe(
			"Minimum order amount (in smallest currency unit) required to apply this discount.",
		),
		maximum_discount_amount: NonNegativeAmountSchema.default(0).describe(
			"Maximum discount amount (in smallest currency unit). 0 means no limit. Useful for capping percentage discounts.",
		),
		currency_options: discountCurrencyOptionsSchema
			.optional()
			.describe(
				"Per-currency discount amounts and thresholds keyed by ISO currency code.",
			),
		max_uses: ColumnIntegerSchema.positive()
			.optional()
			.describe(
				"Maximum total number of times this discount can be redeemed across all customers.",
			),
		max_uses_per_customer: ColumnIntegerSchema.positive()
			.default(1)
			.describe(
				"Maximum number of times a single customer can redeem this discount.",
			),
		duration: DiscountDurationSchema.default(DiscountDuration.ONCE).describe(
			"How long the discount applies. ONCE for a single invoice, REPEATING for a set number of months, FOREVER for all future invoices.",
		),
		duration_in_months: ColumnIntegerSchema.positive()
			.optional()
			.describe(
				"Number of months the discount applies. Required when duration is REPEATING.",
			),
		starts_at: TimestampSchema.optional().describe(
			"Unix timestamp when the discount becomes valid.",
		),
		expires_at: TimestampSchema.optional().describe(
			"Unix timestamp when the discount expires. Must be after starts_at.",
		),
		applies_to_all_products: z
			.boolean()
			.default(false)
			.describe("If true, the discount applies to all products."),
		applies_to_all_prices: z
			.boolean()
			.default(false)
			.describe("If true, the discount applies to all prices."),
		applies_to_all_customers: z
			.boolean()
			.default(true)
			.describe("If true, any customer can use the discount."),
		first_time_customer_only: z
			.boolean()
			.default(false)
			.describe(
				"If true, only customers with no successful payment and no paid invoice above 0 can use this discount.",
			),
		product_ids: z
			.array(ProductIdSchema)
			.optional()
			.describe(
				"List of product IDs this discount applies to. Ignored if applies_to_all_products is true.",
			),
		price_ids: z
			.array(PriceIdSchema)
			.optional()
			.describe(
				"List of price IDs this discount applies to. Ignored if applies_to_all_prices is true.",
			),
		customer_ids: z
			.array(CustomerIdSchema)
			.optional()
			.describe(
				"List of customer IDs allowed to use this discount. Ignored if applies_to_all_customers is true.",
			),
		metadata: MetadataSchema.optional().describe("Arbitrary key-value pairs."),
	})
	.superRefine((data, ctx) => {
		const hasPercent = data.percent_off !== undefined;
		const hasAmount = data.amount_off !== undefined;
		if (hasPercent === hasAmount) {
			ctx.addIssue({
				code: "custom",
				path: [hasPercent ? "amount_off" : "percent_off"],
				message: "Provide exactly one of percent_off or amount_off",
			});
			return;
		}
		const effectiveType = hasPercent
			? Discount.PERCENTAGE
			: Discount.FIXED_AMOUNT;
		if (data.type !== undefined && data.type !== effectiveType) {
			ctx.addIssue({
				code: "custom",
				path: ["type"],
				message: `type '${data.type}' does not match ${hasPercent ? "percent_off" : "amount_off"}`,
			});
		}
		if (hasAmount && data.currency === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["currency"],
				message: "currency is required when amount_off is provided",
			});
		}
		if (
			(data.minimum_amount > 0 || data.maximum_discount_amount > 0) &&
			data.currency === undefined
		) {
			ctx.addIssue({
				code: "custom",
				path: ["currency"],
				message:
					"currency is required when minimum_amount or maximum_discount_amount is greater than 0",
			});
		}
		if (data.currency_options) {
			if (
				data.currency !== undefined &&
				data.currency in data.currency_options
			) {
				ctx.addIssue({
					code: "custom",
					path: ["currency_options", data.currency],
					message:
						"currency_options cannot include the discount's own currency",
				});
			}
			for (const [currency, option] of Object.entries(data.currency_options)) {
				if (!option) continue;
				if (effectiveType === Discount.FIXED_AMOUNT) {
					if (option.amount_off === undefined) {
						ctx.addIssue({
							code: "custom",
							path: ["currency_options", currency, "amount_off"],
							message:
								"amount_off is required for FIXED_AMOUNT currency_options",
						});
					}
				} else if (option.amount_off !== undefined) {
					ctx.addIssue({
						code: "custom",
						path: ["currency_options", currency, "amount_off"],
						message:
							"amount_off is not allowed for PERCENTAGE currency_options",
					});
				}
			}
		}
		if (
			data.duration === DiscountDuration.REPEATING &&
			!data.duration_in_months
		) {
			ctx.addIssue({
				code: "custom",
				path: ["duration_in_months"],
				message: "duration_in_months required when duration is REPEATING",
			});
		}
		if (
			data.starts_at !== undefined &&
			data.expires_at !== undefined &&
			data.starts_at >= data.expires_at
		) {
			ctx.addIssue({
				code: "custom",
				path: ["expires_at"],
				message: "starts_at must be before expires_at",
			});
		}
	});

export const discountRetrieveRequestSchema = DiscountIdRequestSchema;

export const discountUpdateRequestSchema = z
	.object({
		name: z
			.string()
			.max(255)
			.optional()
			.describe("Human-readable name for the discount."),
		description: z
			.string()
			.nullable()
			.optional()
			.describe("Optional description. Pass null to clear."),
		active: z
			.boolean()
			.optional()
			.describe(
				"Whether the discount is currently active and can be redeemed.",
			),
		currency_options: discountCurrencyOptionsSchema
			.optional()
			.describe(
				"Per-currency discount amounts and thresholds keyed by ISO currency code.",
			),
		metadata: MetadataSchema.optional().describe(
			"Arbitrary key-value pairs. Replaces existing metadata entirely.",
		),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const discountDeleteRequestSchema = DiscountIdRequestSchema;

export const discountListRequestSchema = z
	.object({
		code: z.string().optional().describe("Filter by exact discount code."),
		active: queryBooleanSchema.optional().describe("Filter by active status."),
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
	percent_off: z.number().nullable(),
	amount_off: z.number().int().nullable(),
	currency: publishedCurrencySchema.nullable(),
	minimum_amount: z.number().int(),
	maximum_discount_amount: z.number().int(),
	currency_options: discountCurrencyOptionsResponseSchema.default({}),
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
	type?: Discount;
	percent_off?: number;
	amount_off?: number;
	currency?: z.infer<typeof publishedCurrencySchema>;
	minimum_amount: number;
	maximum_discount_amount: number;
}) => {
	const type =
		input.percent_off !== undefined
			? Discount.PERCENTAGE
			: Discount.FIXED_AMOUNT;
	const rawValue =
		type === Discount.PERCENTAGE ? input.percent_off! : input.amount_off!;
	const valueColumns = discountValueColumns(type, rawValue);
	const holdsAmount =
		type === Discount.FIXED_AMOUNT ||
		input.minimum_amount > 0 ||
		input.maximum_discount_amount > 0;
	return {
		type,
		...valueColumns,
		currency: holdsAmount || input.currency ? (input.currency ?? null) : null,
	};
};
