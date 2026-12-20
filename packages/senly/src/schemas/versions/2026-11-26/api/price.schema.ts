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

import { publishedCurrencySchema } from "./published-currency";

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
const NonNegativeAmountSchema = z.number().int().min(0);
const PositiveAmountSchema = z.number().int().positive();
const TransformQuantityCreateSchema = z.object({
	divide_by: ColumnIntegerSchema.positive(),
	round: QuantityRoundSchema.default(TransformQuantityRound.UP),
});
const TransformQuantityResponseSchema = z.object({
	divide_by: z.number().positive().nullable(),
	round: QuantityRoundSchema.nullable(),
});

export const billingThresholdsSchema = z.object({
	amount_gte: PositiveAmountSchema,
});

export const priceCurrencyOptionSchema = z.object({
	unit_amount: NonNegativeAmountSchema.nullable().optional(),
	billing_thresholds: billingThresholdsSchema.nullable().optional(),
});

export const priceCurrencyOptionsSchema = z.partialRecord(
	publishedCurrencySchema,
	priceCurrencyOptionSchema,
);

export const priceCurrencyOptionResponseSchema = z.object({
	unit_amount: z.number().int().nullable(),
	billing_thresholds: billingThresholdsSchema.nullable().optional(),
});

export const priceCurrencyOptionsResponseSchema = z.partialRecord(
	publishedCurrencySchema,
	priceCurrencyOptionResponseSchema,
);

export const taxBehaviorSchema = z.enum(TaxBehavior);

export const priceModelCreateSchema = z
	.object({
		pricing_model: PricingModelSchema.default(Model.FLAT),
		transform_quantity: TransformQuantityCreateSchema.optional(),
	})
	.refine(
		(data) =>
			data.pricing_model !== Model.PACKAGE ||
			data.transform_quantity !== undefined,
		{
			message: "PACKAGE prices require transform_quantity.divide_by",
			path: ["transform_quantity"],
		},
	)
	.refine(
		(data) =>
			data.pricing_model === Model.PACKAGE ||
			data.transform_quantity === undefined,
		{
			message: "Only PACKAGE prices accept transform_quantity",
			path: ["transform_quantity"],
		},
	);

export const priceCreateSchema = priceModelCreateSchema
	.safeExtend({
		product_id: SenlyProductIdSchema,
		meter_id: SenlyMeterIdSchema.optional().describe(
			"Meter ID required for METERED prices",
		),
		unit_amount: NonNegativeAmountSchema.optional(),
		currency: publishedCurrencySchema,
		currency_options: priceCurrencyOptionsSchema.optional(),
		type: PriceTypeSchema.default(Price.ONE_TIME),
		billing_interval: BillingIntervalSchema.optional(),
		billing_interval_count: ColumnIntegerSchema.min(1).optional(),
		trial_period_days: ColumnIntegerSchema.min(0).max(730).optional(),
		usage_aggregation: UsageAggregationSchema.optional(),
		active: z.boolean().default(true),
		billing_thresholds: billingThresholdsSchema
			.optional()
			.describe(
				"Finalizes an interim invoice for a subscription on this METERED price when the unbilled usage amount in the current period reaches amount_gte.",
			),
		tax_behavior: taxBehaviorSchema
			.default(TaxBehavior.EXCLUSIVE)
			.describe(
				"exclusive adds the product's VAT on top of unit_amount; inclusive takes the VAT out of unit_amount, so the customer pays unit_amount.",
			),
		metadata: PriceMetadataSchema.optional(),
	})
	.refine(
		(data) =>
			data.type === Price.ONE_TIME
				? data.billing_interval === undefined &&
					data.billing_interval_count === undefined &&
					data.trial_period_days === undefined
				: Boolean(data.billing_interval && data.billing_interval_count),
		{
			message:
				"billing_interval and billing_interval_count are required for RECURRING and METERED prices, and recurring or trial fields are not allowed for ONE_TIME prices",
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
		(data) => {
			const usageBased =
				data.pricing_model === Model.PER_UNIT ||
				data.pricing_model === Model.TIERED ||
				data.pricing_model === Model.VOLUME;
			return usageBased
				? data.usage_aggregation !== undefined
				: data.usage_aggregation === undefined;
		},
		{
			message:
				"usage_aggregation is required for PER_UNIT, TIERED, and VOLUME models and not allowed for FLAT or PACKAGE models",
			path: ["usage_aggregation"],
		},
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
			data.billing_thresholds === undefined || data.type === Price.METERED,
		{ message: "billing_thresholds is allowed only for METERED prices" },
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

export const priceRetrieveSchema = z.object({
	id: SenlyPriceIdSchema,
});

export const priceUpdateSchema = z
	.object({
		active: z.boolean().optional(),
		currency_options: priceCurrencyOptionsSchema.optional(),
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
		active: queryBooleanSchema
			.optional()
			.describe(
				"Filters on the price's own active flag. A price of an inactive product cannot be sold.",
			),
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
	currency_options: priceCurrencyOptionsResponseSchema.default({}),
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
