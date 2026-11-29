import {
	BillingInterval,
	Model,
	Price,
	Product,
	TransformQuantityRound,
	UsageAggregation,
} from "@senly/shared";
import * as z from "zod";

import { hasAtMostTwoDecimals } from "@/core/utils/basis-points";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

import { dunningOverrideSchema } from "./dunning-override.schema";
import {
	billingThresholdsSchema,
	priceCurrencyOptionsSchema,
	priceResponseSchema,
	taxBehaviorSchema,
} from "./price.schema";
import { publishedCurrencySchema } from "./published-currency";

const MetadataSchema = metadataSchema;
const ColumnIntegerSchema = z.number().int().max(2_147_483_647);
const SenlyProductIdSchema = publicIdSchema("prod");
const SenlyPriceIdSchema = publicIdSchema("price");
const SenlyMeterIdSchema = publicIdSchema("mtr");
// SAFETY: Price is a non-empty string enum.
const PriceTypeSchema = z.enum(Object.values(Price) as [string, ...string[]]);
// SAFETY: Model is a non-empty string enum.
const PricingModelSchema = z.enum(
	Object.values(Model) as [string, ...string[]],
);
// SAFETY: BillingInterval is a non-empty string enum.
const BillingIntervalSchema = z.enum(
	Object.values(BillingInterval) as [string, ...string[]],
);
// SAFETY: UsageAggregation is a non-empty string enum.
const UsageAggregationSchema = z.enum(
	Object.values(UsageAggregation) as [string, ...string[]],
);
// SAFETY: Product is a non-empty string enum.
const ProductTypeSchema = z.enum(
	Object.values(Product) as [string, ...string[]],
);
// SAFETY: TransformQuantityRound is a non-empty string enum.
const TransformQuantityRoundSchema = z
	.enum(Object.values(TransformQuantityRound) as [string, ...string[]])
	.default(TransformQuantityRound.UP);
const TransformQuantitySchema = z.object({
	divide_by: ColumnIntegerSchema.positive(),
	round: TransformQuantityRoundSchema,
});
const MarketingFeatureSchema = z.object({ name: z.string() });
const PackageDimensionsSchema = z.object({
	height: z.number().positive(),
	length: z.number().positive(),
	weight: z.number().positive(),
	width: z.number().positive(),
});
const PackageDimensionsResponseSchema = z.object({
	height: z.number(),
	length: z.number(),
	weight: z.number(),
	width: z.number(),
});

export const defaultPriceDataSchema = z
	.object({
		unit_amount: z.number().int().min(0),
		currency: publishedCurrencySchema,
		currency_options: priceCurrencyOptionsSchema.optional(),
		type: PriceTypeSchema.default(Price.ONE_TIME),
		pricing_model: PricingModelSchema.default(Model.FLAT),
		meter_id: SenlyMeterIdSchema.optional(),
		billing_interval: BillingIntervalSchema.optional(),
		billing_interval_count: ColumnIntegerSchema.positive().optional(),
		trial_period_days: ColumnIntegerSchema.min(0).max(730).optional(),
		usage_aggregation: UsageAggregationSchema.optional(),
		transform_quantity: TransformQuantitySchema.optional(),
		billing_thresholds: billingThresholdsSchema
			.optional()
			.describe(
				"Finalizes an interim invoice for a subscription on this METERED price when the unbilled usage amount in the current period reaches amount_gte.",
			),
		tax_behavior: taxBehaviorSchema.optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine(
		(data) =>
			data.type === Price.METERED
				? data.meter_id !== undefined
				: data.meter_id === undefined,
		{ message: "meter_id is required only for METERED prices" },
	)
	.refine(
		(data) =>
			(data.type !== Price.RECURRING && data.type !== Price.METERED) ||
			(data.billing_interval && data.billing_interval_count),
		{
			message:
				"billing_interval and billing_interval_count required for recurring and metered prices",
		},
	)
	.refine(
		(data) =>
			data.currency_options === undefined ||
			!(data.currency in data.currency_options),
		{
			message: "currency_options cannot include the price's own currency",
			path: ["currency_options"],
		},
	)
	.refine(
		(data) => {
			if (!data.currency_options) return true;
			const isTiered =
				data.pricing_model === Model.TIERED ||
				data.pricing_model === Model.VOLUME;
			return Object.values(data.currency_options).every((option) => {
				if (!option) return true;
				if (isTiered) {
					return (
						option.unit_amount === undefined || option.unit_amount === null
					);
				}
				return option.unit_amount !== undefined && option.unit_amount !== null;
			});
		},
		{
			message:
				"currency_options must provide unit_amount for non-tiered prices and omit it for TIERED/VOLUME prices",
			path: ["currency_options"],
		},
	)
	.refine(
		(data) =>
			!data.currency_options ||
			data.type === Price.METERED ||
			Object.values(data.currency_options).every(
				(option) =>
					!option ||
					option.billing_thresholds === undefined ||
					option.billing_thresholds === null,
			),
		{
			message:
				"currency_options billing_thresholds is allowed only for METERED prices",
			path: ["currency_options"],
		},
	);

export const productCreateRequestSchema = z.object({
	name: z.string().min(1).max(255),
	description: z.string().optional(),
	images: z.array(z.url()).optional(),
	type: ProductTypeSchema.default(Product.SERVICE),
	active: z.boolean().default(true),
	metadata: MetadataSchema.optional(),
	dunning: dunningOverrideSchema.optional(),
	marketing_features: z.array(MarketingFeatureSchema).optional(),
	package_dimensions: PackageDimensionsSchema.optional(),
	shippable: z.boolean().optional(),
	url: z.url().optional(),
	default_price_data: defaultPriceDataSchema.optional(),
	tax: z
		.number()
		.min(0)
		.max(100)
		.refine(hasAtMostTwoDecimals, {
			message: "Tax rate must have at most two decimals",
		})
		.optional()
		.describe("Tax rate in percent, with at most two decimals, such as 7.5."),
});

export const productRetrieveRequestSchema = z.object({
	id: SenlyProductIdSchema,
});

export const productUpdateRequestSchema = z
	.object({
		name: z.string().min(1).max(255).optional(),
		description: z.string().optional(),
		images: z.array(z.url()).optional(),
		type: ProductTypeSchema.optional(),
		active: z.boolean().optional(),
		metadata: MetadataSchema.optional(),
		dunning: dunningOverrideSchema.nullable().optional(),
		marketing_features: z.array(MarketingFeatureSchema).optional(),
		package_dimensions: PackageDimensionsSchema.nullable().optional(),
		shippable: z.boolean().optional(),
		default_price: SenlyPriceIdSchema.optional(),
		default_price_data: defaultPriceDataSchema.optional(),
		url: z.url().nullable().optional(),
	})
	.refine((data) => !(data.default_price && data.default_price_data), {
		message: "default_price and default_price_data are mutually exclusive",
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const productDeleteRequestSchema = z.object({
	id: SenlyProductIdSchema,
});

export const productListRequestSchema = z
	.object({
		active: queryBooleanSchema.optional().describe("Filter by active status."),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: SenlyProductIdSchema.optional(),
		ending_before: SenlyProductIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const productResponseSchema = z.object({
	id: SenlyProductIdSchema,
	object: z.literal("product"),
	name: z.string(),
	description: z.string().nullable(),
	type: ProductTypeSchema.nullable(),
	images: z.array(z.string()),
	active: z.boolean(),
	metadata: MetadataSchema,
	dunning: dunningOverrideSchema.nullable(),
	marketing_features: z.array(MarketingFeatureSchema).nullable(),
	package_dimensions: PackageDimensionsResponseSchema.nullable(),
	shippable: z.boolean(),
	url: z.string().nullable(),
	tax: z
		.number()
		.describe(
			"Tax rate in percent with at most two decimals, charged on top of this product's prices.",
		),
	default_price: priceResponseSchema.nullable(),
	deleted: z.boolean(),
	deleted_at: z.number().int().nullable(),
	created_at: z.number().int(),
	updated_at: z.number().int().nullable(),
});

export const productListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(productResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const productDeleteResponseSchema = z.object({
	id: SenlyProductIdSchema,
	object: z.literal("product"),
	deleted: z.literal(true),
});

export type DefaultPriceData = z.infer<typeof defaultPriceDataSchema>;
export type ProductCreateRequest = z.infer<typeof productCreateRequestSchema>;
export type ProductRetrieveRequest = z.infer<
	typeof productRetrieveRequestSchema
>;
export type ProductUpdateRequest = z.infer<typeof productUpdateRequestSchema>;
export type ProductDeleteRequest = z.infer<typeof productDeleteRequestSchema>;
export type ProductListRequest = z.infer<typeof productListRequestSchema>;
export type ProductResponse = z.infer<typeof productResponseSchema>;
export type ProductListResponse = z.infer<typeof productListResponseSchema>;
export type ProductDeleteResponse = z.infer<typeof productDeleteResponseSchema>;
