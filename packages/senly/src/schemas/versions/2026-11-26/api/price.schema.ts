import {
	BillingInterval,
	Model,
	Price,
	TaxBehavior,
	TransformQuantityRound,
	UsageAggregation,
} from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

import {
	PUBLISHED_CURRENCY,
	publishedCurrencySchema,
} from "./published-currency";

const SenlyPriceIdSchema = publicIdSchema("price");
const SenlyProductIdSchema = publicIdSchema("prod");
const SenlyMeterIdSchema = publicIdSchema("mtr");
// SAFETY: Price is a non-empty string enum.
const PriceTypeSchema = z.enum(Object.values(Price) as [string, ...string[]]);
// SAFETY: TransformQuantityRound is a non-empty string enum.
const QuantityRoundSchema = z.enum(
	Object.values(TransformQuantityRound) as [string, ...string[]],
);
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
const PriceMetadataSchema = metadataSchema;
const ColumnIntegerSchema = z.number().int().max(2_147_483_647);
const TransformQuantityCreateSchema = z.object({
	divide_by: ColumnIntegerSchema.positive(),
	round: QuantityRoundSchema.default(TransformQuantityRound.UP),
});
const TransformQuantityResponseSchema = z.object({
	divide_by: z.number().positive().nullable(),
	round: QuantityRoundSchema.nullable(),
});

export const billingThresholdsSchema = z.object({
	amount_gte: z.number().int().positive().max(2_147_483_647),
});

export const taxBehaviorSchema = z.enum(TaxBehavior);

export const priceCreateSchema = z
	.object({
		product_id: SenlyProductIdSchema,
		meter_id: SenlyMeterIdSchema.optional(),
		unit_amount: ColumnIntegerSchema.min(0).optional(),
		currency: publishedCurrencySchema.default(PUBLISHED_CURRENCY),
		type: PriceTypeSchema.default(Price.ONE_TIME),
		pricing_model: PricingModelSchema.default(Model.FLAT),
		billing_interval: BillingIntervalSchema.optional(),
		billing_interval_count: ColumnIntegerSchema.min(1).optional(),
		trial_period_days: ColumnIntegerSchema.min(0).max(730).optional(),
		usage_aggregation: UsageAggregationSchema.optional(),
		active: z.boolean().default(true),
		transform_quantity: TransformQuantityCreateSchema.optional(),
		billing_thresholds: billingThresholdsSchema.optional(),
		tax_behavior: taxBehaviorSchema.default(TaxBehavior.EXCLUSIVE),
		metadata: PriceMetadataSchema.optional(),
	})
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
			data.type === Price.METERED
				? data.meter_id !== undefined
				: data.meter_id === undefined,
		{
			message: "meter_id is required only for METERED prices",
		},
	)
	.refine(
		(data) =>
			(data.pricing_model !== Model.PER_UNIT &&
				data.pricing_model !== Model.TIERED &&
				data.pricing_model !== Model.VOLUME) ||
			data.usage_aggregation,
		{ message: "usage_aggregation required for usage-based pricing models" },
	)
	.refine(
		(data) =>
			(data.pricing_model !== Model.TIERED &&
				data.pricing_model !== Model.VOLUME) ||
			!data.unit_amount,
		{
			message:
				"unit_amount not allowed for TIERED/VOLUME models (use price tiers)",
		},
	)
	.refine(
		(data) =>
			data.pricing_model !== Model.PACKAGE ||
			data.transform_quantity !== undefined,
		{
			message:
				"transform_quantity.divide_by (the package size) required for PACKAGE prices",
		},
	)
	.refine(
		(data) =>
			data.billing_thresholds === undefined || data.type === Price.METERED,
		{ message: "billing_thresholds is allowed only for METERED prices" },
	);

export const priceRetrieveSchema = z.object({
	id: SenlyPriceIdSchema,
});

export const priceUpdateSchema = z
	.object({
		active: z.boolean().optional(),
		metadata: PriceMetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const priceDeleteSchema = z.object({
	id: SenlyPriceIdSchema,
});

export const priceListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: SenlyPriceIdSchema.optional(),
		ending_before: SenlyPriceIdSchema.optional(),
		product_id: SenlyProductIdSchema.optional(),
		active: queryBooleanSchema.optional(),
		currency: publishedCurrencySchema.optional(),
		type: PriceTypeSchema.optional(),
		pricing_model: PricingModelSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const priceResponseSchema = z.object({
	id: SenlyPriceIdSchema,
	object: z.literal("price"),
	product_id: SenlyProductIdSchema,
	meter_id: SenlyMeterIdSchema.nullable(),
	unit_amount: z.number().int().nullable(),
	currency: publishedCurrencySchema,
	type: PriceTypeSchema,
	pricing_model: PricingModelSchema,
	model: PricingModelSchema,
	billing_interval: BillingIntervalSchema.nullable(),
	billing_interval_count: z.number().int().nullable(),
	trial_period_days: z.number().int().nullable(),
	usage_aggregation: UsageAggregationSchema.nullable(),
	transform_quantity: TransformQuantityResponseSchema,
	billing_thresholds: billingThresholdsSchema.nullable(),
	tax_behavior: taxBehaviorSchema,
	active: z.boolean(),
	archived_at: z.number().int().nullable(),
	metadata: PriceMetadataSchema.default({}),
	created_at: z.number().int(),
	updated_at: z.number().int().nullable(),
});

export const priceListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(priceResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const priceDeleteResponseSchema = z.object({
	id: SenlyPriceIdSchema,
	object: z.literal("price"),
	deleted: z.literal(true),
});

export type PriceCreateRequest = z.infer<typeof priceCreateSchema>;
export type PriceRetrieveRequest = z.infer<typeof priceRetrieveSchema>;
export type PriceUpdateRequest = z.infer<typeof priceUpdateSchema>;
export type PriceDeleteRequest = z.infer<typeof priceDeleteSchema>;
export type PriceListRequest = z.infer<typeof priceListSchema>;
export type PriceResponse = z.infer<typeof priceResponseSchema>;
export type PriceListResponse = z.infer<typeof priceListResponseSchema>;
export type PriceDeleteResponse = z.infer<typeof priceDeleteResponseSchema>;
