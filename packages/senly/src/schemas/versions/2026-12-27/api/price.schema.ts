import { Model, Price } from "@senly/shared";
import * as z from "zod";

import * as previous from "../../2026-11-26/api/price.schema";
import {
	priceCurrencyOptionSchema,
	priceCurrencyOptionResponseSchema,
	priceModelCreateSchema,
} from "../../2026-11-26/api/price.schema";
import { publishedCurrencySchema } from "./published-currency";

export const priceCurrencyOptionsSchema = z.partialRecord(
	publishedCurrencySchema,
	priceCurrencyOptionSchema,
);

export const priceCurrencyOptionsResponseSchema = z.partialRecord(
	publishedCurrencySchema,
	priceCurrencyOptionResponseSchema,
);

export const priceCreateSchema = priceModelCreateSchema
	.safeExtend({
		...previous.priceCreateSchema.shape,
		currency: publishedCurrencySchema,
		currency_options: priceCurrencyOptionsSchema.optional(),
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

export const priceUpdateSchema = z
	.object({
		...previous.priceUpdateSchema.shape,
		currency_options: priceCurrencyOptionsSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const priceListSchema = z
	.object({
		...previous.priceListSchema.shape,
		currency: publishedCurrencySchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const priceResponseSchema = previous.priceResponseSchema.extend({
	currency: publishedCurrencySchema,
	currency_options: priceCurrencyOptionsResponseSchema.default({}),
});

export const priceListResponseSchema = previous.priceListResponseSchema.extend({
	data: z.array(priceResponseSchema),
});

export type PriceCreateRequest = z.infer<typeof priceCreateSchema>;

export type PriceUpdateRequest = z.infer<typeof priceUpdateSchema>;

export type PriceListRequest = z.infer<typeof priceListSchema>;

export type PriceResponse = z.infer<typeof priceResponseSchema>;

export type PriceListResponse = z.infer<typeof priceListResponseSchema>;
