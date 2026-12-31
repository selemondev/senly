import { Model, Price } from "@senly/shared";
import * as z from "zod";

import { priceModelCreateSchema } from "../../2026-11-26/api/price.schema";
import * as previous from "../../2026-11-26/api/product.schema";
import {
	priceCurrencyOptionsSchema,
	priceResponseSchema,
} from "./price.schema";
import { publishedCurrencySchema } from "./published-currency";

export const defaultPriceDataSchema = priceModelCreateSchema
	.safeExtend({
		...previous.defaultPriceDataSchema.shape,
		currency: publishedCurrencySchema,
		currency_options: priceCurrencyOptionsSchema.optional(),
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

export const productCreateRequestSchema =
	previous.productCreateRequestSchema.extend({
		default_price_data: defaultPriceDataSchema.optional(),
	});

export const productUpdateRequestSchema = z
	.object({
		...previous.productUpdateRequestSchema.shape,
		default_price_data: defaultPriceDataSchema.optional(),
	})
	.refine((data) => !(data.default_price && data.default_price_data), {
		message: "default_price and default_price_data are mutually exclusive",
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const productResponseSchema = previous.productResponseSchema.extend({
	default_price: priceResponseSchema.nullable(),
});

export const productListResponseSchema =
	previous.productListResponseSchema.extend({
		data: z.array(productResponseSchema),
	});

export type DefaultPriceData = z.infer<typeof defaultPriceDataSchema>;

export type ProductCreateRequest = z.infer<typeof productCreateRequestSchema>;

export type ProductUpdateRequest = z.infer<typeof productUpdateRequestSchema>;

export type ProductResponse = z.infer<typeof productResponseSchema>;

export type ProductListResponse = z.infer<typeof productListResponseSchema>;
