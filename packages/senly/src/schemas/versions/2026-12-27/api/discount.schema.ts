import { Discount, DiscountDuration } from "@senly/shared";
import * as z from "zod";

import { discountValueColumns } from "@/core/utils/basis-points";

import * as previous from "../../2026-11-26/api/discount.schema";
import {
	discountCurrencyOptionSchema,
	discountCurrencyOptionResponseSchema,
} from "../../2026-11-26/api/discount.schema";
import { publishedCurrencySchema } from "./published-currency";

export const discountCurrencyOptionsSchema = z.partialRecord(
	publishedCurrencySchema,
	discountCurrencyOptionSchema,
);

export const discountCurrencyOptionsResponseSchema = z.partialRecord(
	publishedCurrencySchema,
	discountCurrencyOptionResponseSchema,
);

export const discountCreateRequestSchema = z
	.object({
		...previous.discountCreateRequestSchema.shape,
		currency: publishedCurrencySchema
			.optional()
			.describe(
				"Three-letter ISO currency code. Required when amount_off, minimum_amount > 0, or maximum_discount_amount > 0 is set.",
			),
		currency_options: discountCurrencyOptionsSchema
			.optional()
			.describe(
				"Per-currency discount amounts and thresholds keyed by ISO currency code.",
			),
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

export const discountUpdateRequestSchema = z
	.object({
		...previous.discountUpdateRequestSchema.shape,
		currency_options: discountCurrencyOptionsSchema
			.optional()
			.describe(
				"Per-currency discount amounts and thresholds keyed by ISO currency code.",
			),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const discountResponseSchema = previous.discountResponseSchema.extend({
	currency: publishedCurrencySchema.nullable(),
	currency_options: discountCurrencyOptionsResponseSchema.default({}),
});

export const discountListResponseSchema =
	previous.discountListResponseSchema.extend({
		data: z.array(discountResponseSchema),
	});

export type DiscountCreateRequest = z.infer<typeof discountCreateRequestSchema>;

export type DiscountUpdateRequest = z.infer<typeof discountUpdateRequestSchema>;

export type DiscountResponse = z.infer<typeof discountResponseSchema>;

export type DiscountListResponse = z.infer<typeof discountListResponseSchema>;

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
