import { SubscriptionScheduleStatus } from "@senly/shared";
import * as z from "zod";

import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const ScheduleStatusSchema = z.enum(SubscriptionScheduleStatus);
const SubscriptionScheduleIdSchema = publicIdSchema("ss");
const SubscriptionIdSchema = publicIdSchema("sub");
const CustomerIdSchema = publicIdSchema("cus");
const PriceIdSchema = publicIdSchema("price");
const DiscountIdSchema = publicIdSchema("di");
const TimestampSchema = z.number().int();

export const SUBSCRIPTION_SCHEDULE_MAX_PHASES = 10;

export const subscriptionSchedulePhaseItemSchema = z.object({
	price_id: PriceIdSchema,
	quantity: z.number().int().min(1).max(2_147_483_647).default(1),
});

const SchedulePhaseDiscountSchema = z.object({
	discount_id: DiscountIdSchema,
});

export const subscriptionSchedulePhaseRequestSchema = z.object({
	items: z
		.array(subscriptionSchedulePhaseItemSchema)
		.min(1)
		.describe(
			"The subscription's full item list for the phase. Each price appears once.",
		),
	iterations: z
		.number()
		.int()
		.min(1)
		.optional()
		.describe(
			"Billing periods the phase lasts. Required on every phase except the last; the last phase runs until the subscription changes again.",
		),
	discounts: z
		.array(SchedulePhaseDiscountSchema)
		.max(MAX_STACKED_DISCOUNTS_LIMIT)
		.optional()
		.describe(
			"Discounts that apply while the phase lasts, in the order they apply. When the phase starts they replace the discounts of the phase before it, and they end when the phase ends. Each one needs an amount in the subscription currency.",
		),
});

export const subscriptionSchedulePhasesSchema = z
	.array(subscriptionSchedulePhaseRequestSchema)
	.min(1)
	.max(SUBSCRIPTION_SCHEDULE_MAX_PHASES)
	.superRefine((phases, issue) => {
		const last = phases.length - 1;
		for (const [index, phase] of phases.entries()) {
			const priceIds = phase.items.map((item) => item.price_id);
			if (new Set(priceIds).size !== priceIds.length) {
				issue.addIssue({
					code: "custom",
					path: [index, "items"],
					message:
						"Each price appears once per phase; set its quantity instead",
				});
			}
			if (index < last && phase.iterations === undefined) {
				issue.addIssue({
					code: "custom",
					path: [index, "iterations"],
					message: "iterations is required on every phase except the last one",
				});
			}
			if (index === last && phase.iterations !== undefined) {
				issue.addIssue({
					code: "custom",
					path: [index, "iterations"],
					message:
						"The last phase runs until the subscription changes again; remove iterations from it",
				});
			}
		}
	});

export const subscriptionScheduleCreateSchema = z.object({
	subscription_id: SubscriptionIdSchema,
	phases: subscriptionSchedulePhasesSchema,
	metadata: metadataSchema.optional(),
});

export const subscriptionScheduleUpdateSchema = z.object({
	phases: subscriptionSchedulePhasesSchema,
});

export const subscriptionScheduleRetrieveSchema = z.object({
	id: SubscriptionScheduleIdSchema,
});

export const subscriptionScheduleListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: SubscriptionScheduleIdSchema.optional(),
		ending_before: SubscriptionScheduleIdSchema.optional(),
		subscription_id: SubscriptionIdSchema.optional(),
		customer_id: CustomerIdSchema.optional(),
		status: ScheduleStatusSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const subscriptionSchedulePhaseResponseSchema = z.object({
	start_date: TimestampSchema,
	end_date: TimestampSchema.nullable(),
	iterations: z.number().int().nullable(),
	items: z.array(
		z.object({
			price_id: PriceIdSchema,
			quantity: z.number().int(),
		}),
	),
	discounts: z.array(SchedulePhaseDiscountSchema),
	applied_at: TimestampSchema.nullable(),
});

export const subscriptionScheduleLastErrorSchema = z.object({
	code: z.string(),
	message: z.string(),
});

export const subscriptionScheduleResponseSchema = z.object({
	id: SubscriptionScheduleIdSchema,
	object: z.literal("subscription_schedule"),
	subscription_id: SubscriptionIdSchema,
	customer_id: CustomerIdSchema,
	status: ScheduleStatusSchema,
	phases: z.array(subscriptionSchedulePhaseResponseSchema),
	next_phase_at: TimestampSchema.nullable(),
	completed_at: TimestampSchema.nullable(),
	canceled_at: TimestampSchema.nullable(),
	failed_at: TimestampSchema.nullable(),
	last_error: subscriptionScheduleLastErrorSchema.nullable(),
	metadata: metadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const subscriptionScheduleListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(subscriptionScheduleResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type SubscriptionSchedulePhaseRequest = z.infer<
	typeof subscriptionSchedulePhaseRequestSchema
>;
export type SubscriptionScheduleCreateRequest = z.infer<
	typeof subscriptionScheduleCreateSchema
>;
export type SubscriptionScheduleUpdateRequest = z.infer<
	typeof subscriptionScheduleUpdateSchema
>;
export type SubscriptionScheduleRetrieveRequest = z.infer<
	typeof subscriptionScheduleRetrieveSchema
>;
export type SubscriptionScheduleListRequest = z.infer<
	typeof subscriptionScheduleListSchema
>;
export type SubscriptionSchedulePhaseResponse = z.infer<
	typeof subscriptionSchedulePhaseResponseSchema
>;
export type SubscriptionScheduleLastError = z.infer<
	typeof subscriptionScheduleLastErrorSchema
>;
export type SubscriptionScheduleResponse = z.infer<
	typeof subscriptionScheduleResponseSchema
>;
export type SubscriptionScheduleListResponse = z.infer<
	typeof subscriptionScheduleListResponseSchema
>;
