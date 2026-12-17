import {
	CollectionMethod,
	PauseBehavior,
	ProrationBehavior,
	SubscriptionStatus,
	TrialMissingPaymentMethod,
} from "@senly/shared";
import * as z from "zod";

import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { dunningOverrideSchema } from "./dunning-override.schema";
import { billingThresholdsSchema, priceResponseSchema } from "./price.schema";
import { publishedCurrencySchema } from "./published-currency";
import {
	subscriptionScheduleResponseSchema,
	subscriptionSchedulePhasesSchema,
} from "./subscription-schedule.schema";

const MetadataSchema = metadataSchema;
// SAFETY: SubscriptionStatus is a non-empty string enum.
const SubscriptionStatusSchema = z.enum(
	Object.values(SubscriptionStatus) as [string, ...string[]],
);
// SAFETY: PauseBehavior is a non-empty string enum.
const PauseBehaviorSchema = z.enum(
	Object.values(PauseBehavior) as [string, ...string[]],
);
// SAFETY: CollectionMethod is a non-empty string enum.
const CollectionMethodSchema = z.enum(
	Object.values(CollectionMethod) as [string, ...string[]],
);
// SAFETY: ProrationBehavior is a non-empty string enum.
const ProrationBehaviorSchema = z.enum(
	Object.values(ProrationBehavior) as [string, ...string[]],
);
const TrialSettingsSchema = z.object({
	end_behavior: z.object({
		// SAFETY: TrialMissingPaymentMethod is a non-empty string enum.
		missing_payment_method: z
			.enum(Object.values(TrialMissingPaymentMethod) as [string, ...string[]])
			.describe(
				"What happens at trial end when the subscription has no payment method and collection_method is CHARGE_AUTOMATICALLY. CANCEL cancels the subscription; CREATE_INVOICE invoices the first period.",
			),
	}),
});
const PriceIdSchema = publicIdSchema("price");
const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");
const DiscountIdSchema = publicIdSchema("di");
const DiscountListSchema = z
	.array(
		z.object({
			discount_id: DiscountIdSchema.describe("A discount to apply."),
		}),
	)
	.max(MAX_STACKED_DISCOUNTS_LIMIT);
const SubscriptionIdSchema = publicIdSchema("sub");
const SubscriptionItemIdSchema = publicIdSchema("si");
const MeterIdSchema = publicIdSchema("mtr");
const InvoiceIdSchema = publicIdSchema("in");
const TestClockIdSchema = publicIdSchema("clock");
const TimestampSchema = z.number().int();
const MAX_TRIAL_DAYS = 730;
const QuantitySchema = z.number().int();

export const subscriptionItemRequestSchema = z.object({
	price_id: PriceIdSchema.describe("A recurring price ID."),
	quantity: QuantitySchema.min(1).default(1),
	metadata: MetadataSchema.optional(),
});

export const subscriptionCreateRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.describe("The customer to subscribe."),
		items: z
			.array(subscriptionItemRequestSchema)
			.min(1)
			.optional()
			.describe(
				"The subscription items (price + quantity). Required unless phases is sent.",
			),
		phases: subscriptionSchedulePhasesSchema
			.optional()
			.describe(
				"Pricing phases in order, such as an introductory price followed by the regular price. The first phase replaces items and starts now, after any trial; each later phase starts after the iterations of the phase before it. With more than one phase, Senly creates a subscription schedule for the later phases in the same transaction and returns it as schedule. Cannot be sent with items.",
			),
		currency: publishedCurrencySchema
			.optional()
			.describe(
				"Optional currency for the subscription. Defaults to the first item's price currency.",
			),
		payment_method_id: PaymentMethodIdSchema.optional().describe(
			"The payment method to charge. Falls back to the customer's default.",
		),
		discount_id: DiscountIdSchema.optional().describe(
			"A discount to apply to this subscription.",
		),
		discounts: DiscountListSchema.optional().describe(
			"Discounts to apply, in the order they apply. Replaces discount_id and cannot be sent with it. The instance option discounts.maxStacked sets how many are accepted (default 1) and discounts.stacking sets whether they add together or only the largest applies.",
		),
		trial_period_days: z
			.number()
			.int()
			.min(0)
			.max(MAX_TRIAL_DAYS)
			.optional()
			.describe(
				"Number of trial days before the first charge. Without it, the longest trial_period_days among the items' prices applies. Cannot be sent with trial_end.",
			),
		trial_end: TimestampSchema.optional().describe(
			"Unix timestamp in seconds when the trial ends. Must be in the future. Cannot be sent with trial_period_days.",
		),
		trial_settings: TrialSettingsSchema.optional(),
		billing_cycle_anchor: TimestampSchema.optional().describe(
			"Unix timestamp in seconds of the first full billing period's start. Later charges land on the same day of the period. Must be after the start (or after trial_end) and no later than one billing interval after it. Cannot be sent with billing_cycle_anchor_config or phases.",
		),
		billing_cycle_anchor_config: z
			.object({
				day_of_month: z
					.number()
					.int()
					.min(1)
					.max(31)
					.describe(
						"Day of the month that charges land on. Days 29 to 31 move to the last day of shorter months in the billing time zone.",
					),
			})
			.optional()
			.describe(
				"Sets the billing day by day of month for monthly and yearly prices. Cannot be sent with billing_cycle_anchor or phases.",
			),
		proration_behavior: z
			.enum([ProrationBehavior.CREATE_PRORATIONS, ProrationBehavior.NONE])
			.optional()
			.describe(
				"How the short first period up to the billing cycle anchor is billed. CREATE_PRORATIONS (default) charges the prorated amount; NONE makes it free and is not accepted with a trial.",
			),
		cancel_at_period_end: z
			.boolean()
			.default(false)
			.describe(
				"If true, the subscription will cancel at the end of the current period.",
			),
		collection_method: CollectionMethodSchema.default(
			CollectionMethod.CHARGE_AUTOMATICALLY,
		).describe(
			"How to collect payment. SEND_INVOICE requires days_until_due and finalizes and emails the first invoice when the subscription starts.",
		),
		days_until_due: z
			.number()
			.int()
			.positive()
			.optional()
			.describe(
				"Number of days to pay an invoice. Required when collection_method is SEND_INVOICE.",
			),
		billing_thresholds: billingThresholdsSchema
			.optional()
			.describe(
				"Finalizes an interim invoice for metered usage when the unbilled usage amount in the current period reaches amount_gte.",
			),
		metadata: MetadataSchema.optional(),
		dunning: dunningOverrideSchema.optional(),
	})
	.refine(
		(data) =>
			data.collection_method !== CollectionMethod.SEND_INVOICE ||
			data.days_until_due,
		{
			message: "days_until_due required when collection_method is SEND_INVOICE",
		},
	)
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

export const subscriptionRetrieveRequestSchema = z.object({
	id: SubscriptionIdSchema,
});

export const SUBSCRIPTION_UPDATE_APPLY_AT = ["now", "period_end"] as const;

export const subscriptionUpdateRequestSchema = z
	.object({
		items: z
			.array(subscriptionItemRequestSchema)
			.min(1)
			.optional()
			.describe("Replace the subscription's items entirely."),
		payment_method_id: PaymentMethodIdSchema.optional(),
		discount_id: DiscountIdSchema.nullable()
			.optional()
			.describe("Pass null to remove the discount."),
		discounts: DiscountListSchema.optional().describe(
			"Replaces the subscription's discounts, in the order they apply. Pass an empty array to remove every discount. Cannot be sent with discount_id.",
		),
		cancel_at_period_end: z.boolean().optional(),
		collection_method: CollectionMethodSchema.optional(),
		days_until_due: z.number().int().positive().optional(),
		billing_thresholds: billingThresholdsSchema
			.nullable()
			.optional()
			.describe("Pass null to stop threshold invoicing."),
		proration_behavior: ProrationBehaviorSchema.optional().describe(
			"How to handle prorations when items change mid-cycle. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once when an additional charge is due. Omitted means CREATE_PRORATIONS when the items add or remove a price, and no proration when only quantities or metadata change. Items on a different billing interval start a new period now on an ACTIVE or PAST_DUE subscription and invoice it at once; CREATE_PRORATIONS and ALWAYS_INVOICE credit the unused time of the old period on that invoice, up to the amount paid for it net of refunds plus any proration credit applied to it, and NONE gives no credit. On a TRIALING subscription the new interval starts when the trial ends.",
		),
		trial_end: z
			.union([TimestampSchema, z.literal("now")])
			.optional()
			.describe(
				'Moves the trial end of a TRIALING subscription to this Unix timestamp in seconds. "now" ends the trial before the response, which shows the subscription in its post-trial status with the first invoice already created.',
			),
		trial_settings: TrialSettingsSchema.optional(),
		apply_at: z
			.enum(SUBSCRIPTION_UPDATE_APPLY_AT)
			.optional()
			.describe(
				"period_end keeps the current items until the period ends and creates a subscription schedule that swaps in the new items at renewal. The response then carries the schedule. Only items go with period_end.",
			),
		metadata: MetadataSchema.optional(),
		dunning: dunningOverrideSchema.nullable().optional(),
	})
	.refine(
		(data) => {
			const {
				proration_behavior: _proration_behavior,
				apply_at: _apply_at,
				...updateFields
			} = data;
			return Object.values(updateFields).some((val) => val !== undefined);
		},
		{
			message:
				"At least one field must be provided (excluding proration_behavior and apply_at)",
		},
	)
	.refine(
		(data) => data.discount_id === undefined || data.discounts === undefined,
		{
			message: "discount_id and discounts cannot be sent together",
			path: ["discounts"],
		},
	)
	.superRefine((data, issue) => {
		if (data.apply_at !== "period_end") return;
		if (data.items === undefined) {
			issue.addIssue({
				code: "custom",
				path: ["items"],
				message: "items is required when apply_at is period_end",
			});
		}
		for (const [index, item] of (data.items ?? []).entries()) {
			if (item.metadata !== undefined) {
				issue.addIssue({
					code: "custom",
					path: ["items", index, "metadata"],
					message:
						"Item metadata is not scheduled; set it with POST /subscription_items/:id after the change applies",
				});
			}
		}
		for (const field of [
			"payment_method_id",
			"discount_id",
			"discounts",
			"cancel_at_period_end",
			"collection_method",
			"days_until_due",
			"metadata",
			"dunning",
			"trial_end",
			"trial_settings",
		] as const) {
			if (data[field] !== undefined) {
				issue.addIssue({
					code: "custom",
					path: [field],
					message: `${field} applies now; send it in a separate request without apply_at`,
				});
			}
		}
		if (
			data.proration_behavior !== undefined &&
			data.proration_behavior !== ProrationBehavior.NONE
		) {
			issue.addIssue({
				code: "custom",
				path: ["proration_behavior"],
				message:
					"A change at period end has nothing to prorate; send proration_behavior NONE or leave it out",
			});
		}
	});

export const subscriptionCancelRequestSchema = z
	.object({
		cancel_at_period_end: z
			.boolean()
			.default(true)
			.describe(
				"If true, the subscription remains active until the end of the current period. If false, cancels immediately.",
			),
		prorate: z
			.boolean()
			.default(true)
			.describe(
				"If canceling immediately, credit the unused portion of the current period. A period invoice still in draft is reduced to the used part and finalized in the same request. A paid period invoice credits the closing invoice, up to the amount paid net of refunds plus any proration credit applied to it, and the part the closing invoice cannot absorb goes to the customer's balance. The cancel is refused when the period invoice is open, uncollectible or void, or when a proration invoice for the period is unpaid.",
			),
		refund: z
			.boolean()
			.default(false)
			.describe(
				"With cancel_at_period_end: false and prorate: true, refunds the unused part of the current period to the shilling payments that paid for it, up to the amount paid net of refunds, instead of crediting it to the closing invoice and the customer's balance. A partial refund of a shilling payment rounds down to whole shillings; the remainder goes to the customer's balance. The response lists each refund in proration_refund.",
			),
	})
	.refine(
		(data) => !data.refund || (!data.cancel_at_period_end && data.prorate),
		{
			message:
				"refund: true needs cancel_at_period_end: false and prorate: true",
			path: ["refund"],
		},
	);

export const subscriptionPauseRequestSchema = z.object({
	resumes_at: TimestampSchema.optional().describe(
		"Unix timestamp, in the future, when the subscription resumes on its own, without proration. If omitted, the subscription stays paused until manually resumed.",
	),
	pause_behavior: PauseBehaviorSchema.default(
		PauseBehavior.KEEP_AS_DRAFT,
	).describe(
		"KEEP_AS_DRAFT leaves invoices as they are and holds their finalization and collection until the subscription resumes. VOID voids draft and open invoices and cancels their live payment intents. MARK_UNCOLLECTIBLE marks open invoices uncollectible.",
	),
});

export const subscriptionResumeRequestSchema = z.object({
	proration_behavior: ProrationBehaviorSchema.optional().describe(
		"How to handle the resumed portion of the current billing period. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once.",
	),
});

export const subscriptionListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional().describe("Filter by customer."),
		status: SubscriptionStatusSchema.optional().describe(
			"Filter by subscription status.",
		),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: SubscriptionIdSchema.optional(),
		ending_before: SubscriptionIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const subscriptionItemResponseSchema = z.object({
	id: SubscriptionItemIdSchema,
	object: z.literal("subscription_item"),
	subscription_id: SubscriptionIdSchema,
	price: priceResponseSchema,
	meter_id: MeterIdSchema.nullable(),
	quantity: QuantitySchema,
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const subscriptionResponseSchema = z.object({
	id: SubscriptionIdSchema,
	object: z.literal("subscription"),
	customer_id: CustomerIdSchema,
	currency: publishedCurrencySchema,
	payment_method_id: PaymentMethodIdSchema.nullable(),
	discount_id: DiscountIdSchema.nullable(),
	discounts: z
		.array(z.object({ discount_id: DiscountIdSchema }))
		.describe(
			"Every discount on the subscription, in the order they apply. The first entry is discount_id.",
		),
	status: SubscriptionStatusSchema,
	items: z.array(subscriptionItemResponseSchema),
	current_period_start: TimestampSchema,
	current_period_end: TimestampSchema,
	billing_cycle_anchor: TimestampSchema.nullable(),
	billing_time_zone: z.string(),
	trial_start: TimestampSchema.nullable(),
	trial_end: TimestampSchema.nullable(),
	trial_settings: TrialSettingsSchema,
	cancel_at_period_end: z.boolean(),
	canceled_at: TimestampSchema.nullable(),
	cancel_at: TimestampSchema.nullable(),
	ended_at: TimestampSchema.nullable(),
	collection_method: CollectionMethodSchema,
	days_until_due: TimestampSchema.nullable(),
	billing_thresholds: billingThresholdsSchema.nullable(),
	mode: z.enum(["live", "test"]),
	test_clock_id: TestClockIdSchema.nullable(),
	metadata: MetadataSchema.default({}),
	dunning: dunningOverrideSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
	paused_at: TimestampSchema.nullable(),
	resumes_at: TimestampSchema.nullable(),
});

export const subscriptionListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(subscriptionResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const subscriptionProrationCreditSchema = z.object({
	invoice_id: InvoiceIdSchema,
	invoice_number: z.string().nullable(),
	amount: z.number().int().positive(),
	currency: z.string(),
});

export const subscriptionProrationRefundSchema = z.object({
	amount: z.number().int().positive(),
	currency: z.string(),
	refunds: z.array(
		z.object({
			id: publicIdSchema("ref"),
			payment_intent_id: publicIdSchema("pi"),
			amount: z.number().int().positive(),
			status: z.string(),
		}),
	),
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

export type SubscriptionProrationCredit = z.infer<
	typeof subscriptionProrationCreditSchema
>;
export type SubscriptionScheduledUpdateResponse = z.infer<
	typeof subscriptionScheduledUpdateResponseSchema
>;
export type SubscriptionProrationRefund = z.infer<
	typeof subscriptionProrationRefundSchema
>;
export type SubscriptionItemRequest = z.infer<
	typeof subscriptionItemRequestSchema
>;
export type SubscriptionCreateRequest = z.infer<
	typeof subscriptionCreateRequestSchema
>;
export type SubscriptionRetrieveRequest = z.infer<
	typeof subscriptionRetrieveRequestSchema
>;
export type SubscriptionUpdateRequest = z.infer<
	typeof subscriptionUpdateRequestSchema
>;
export type SubscriptionCancelRequest = z.infer<
	typeof subscriptionCancelRequestSchema
>;
export type SubscriptionPauseRequest = z.infer<
	typeof subscriptionPauseRequestSchema
>;
export type SubscriptionResumeRequest = z.infer<
	typeof subscriptionResumeRequestSchema
>;
export type SubscriptionListRequest = z.infer<
	typeof subscriptionListRequestSchema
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
