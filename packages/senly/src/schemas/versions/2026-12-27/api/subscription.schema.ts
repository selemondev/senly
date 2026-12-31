import * as z from "zod";

import { subscriptionScheduleResponseSchema } from "../../2026-11-26/api/subscription-schedule.schema";
import * as previous from "../../2026-11-26/api/subscription.schema";
import {
	subscriptionProrationCreditSchema,
	subscriptionProrationRefundSchema,
} from "../../2026-11-26/api/subscription.schema";
import { priceResponseSchema } from "./price.schema";
import { publishedCurrencySchema } from "./published-currency";

export const subscriptionCreateRequestSchema = z
	.object({
		...previous.subscriptionCreateRequestSchema.shape,
		currency: publishedCurrencySchema
			.optional()
			.describe(
				"Optional currency for the subscription. Defaults to the first item's price currency.",
			),
	})
	.superRefine((data, issue) => {
		if (data.items !== undefined && data.phases !== undefined) {
			issue.addIssue({
				code: "custom",
				path: ["phases"],
				message:
					"items and phases cannot be sent together; put the first phase's items in phases[0].items",
			});
		}
		if (data.items === undefined && data.phases === undefined) {
			issue.addIssue({
				code: "custom",
				path: ["items"],
				message: "Send items or phases",
			});
		}
	})
	.refine(
		(data) =>
			data.trial_end === undefined || data.trial_period_days === undefined,
		{
			message: "trial_end and trial_period_days cannot be sent together",
			path: ["trial_end"],
		},
	)
	.refine(
		(data) =>
			data.billing_cycle_anchor === undefined ||
			data.billing_cycle_anchor_config === undefined,
		{
			message:
				"billing_cycle_anchor and billing_cycle_anchor_config cannot be sent together",
			path: ["billing_cycle_anchor_config"],
		},
	)
	.refine(
		(data) =>
			data.phases === undefined ||
			(data.billing_cycle_anchor === undefined &&
				data.billing_cycle_anchor_config === undefined),
		{
			message:
				"billing_cycle_anchor and billing_cycle_anchor_config cannot be sent with phases",
			path: ["phases"],
		},
	)
	.refine(
		(data) => data.discount_id === undefined || data.discounts === undefined,
		{
			message: "discount_id and discounts cannot be sent together",
			path: ["discounts"],
		},
	);

export const subscriptionItemResponseSchema =
	previous.subscriptionItemResponseSchema.extend({
		price: priceResponseSchema,
	});

export const subscriptionResponseSchema =
	previous.subscriptionResponseSchema.extend({
		currency: publishedCurrencySchema,
		items: z.array(subscriptionItemResponseSchema),
	});

export const subscriptionListResponseSchema =
	previous.subscriptionListResponseSchema.extend({
		data: z.array(subscriptionResponseSchema),
	});

export const subscriptionCancelResponseSchema =
	subscriptionResponseSchema.extend({
		proration_credit: subscriptionProrationCreditSchema.nullable(),
		proration_refund: subscriptionProrationRefundSchema.nullable(),
	});

export const subscriptionScheduledUpdateResponseSchema =
	subscriptionResponseSchema.extend({
		schedule: subscriptionScheduleResponseSchema.optional(),
	});

export type SubscriptionScheduledUpdateResponse = z.infer<
	typeof subscriptionScheduledUpdateResponseSchema
>;

export type SubscriptionCreateRequest = z.infer<
	typeof subscriptionCreateRequestSchema
>;

export type SubscriptionItemResponse = z.infer<
	typeof subscriptionItemResponseSchema
>;

export type SubscriptionResponse = z.infer<typeof subscriptionResponseSchema>;

export type SubscriptionListResponse = z.infer<
	typeof subscriptionListResponseSchema
>;

export type SubscriptionCancelResponse = z.infer<
	typeof subscriptionCancelResponseSchema
>;
