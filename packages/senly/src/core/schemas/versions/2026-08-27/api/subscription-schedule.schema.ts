/**
 * Refactor notes:
 * - Reused shared ID request, quantity, and timestamp schemas across schedule payloads.
 * - Kept the validation contract unchanged.
 */

import { SubscriptionScheduleStatus } from "@senly/shared";
import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const ScheduleStatusSchema = z.enum(
	Object.values(SubscriptionScheduleStatus) as [string, ...string[]],
);
const SubscriptionScheduleIdSchema = publicIdSchema("ss");
const SubscriptionIdSchema = publicIdSchema("sub");
const CustomerIdSchema = publicIdSchema("cus");
const PriceIdSchema = publicIdSchema("price");
const PaymentMethodIdSchema = publicIdSchema("pm");
const TimestampSchema = z.number().int();
const QuantitySchema = z.number().int();
const SubscriptionScheduleIdRequestSchema = z.object({
	id: SubscriptionScheduleIdSchema,
});

export const subscriptionScheduleCreateSchema = z
	.object({
		subscription_id: SubscriptionIdSchema,
		customer_id: CustomerIdSchema,
		scheduled_at: TimestampSchema,
		new_price_id: PriceIdSchema.optional(),
		new_quantity: QuantitySchema.min(1).optional(),
		new_payment_method_id: PaymentMethodIdSchema.optional(),
		cancel_at_scheduled_time: z.boolean().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine(
		(data) =>
			data.new_price_id ||
			data.new_quantity ||
			data.new_payment_method_id ||
			data.cancel_at_scheduled_time,
		{
			message:
				"At least one change must be specified (new_price_id, new_quantity, new_payment_method_id, or cancel_at_scheduled_time)",
		},
	);

export const subscriptionScheduleRetrieveSchema =
	SubscriptionScheduleIdRequestSchema;

export const subscriptionScheduleUpdateSchema = z
	.object({
		scheduled_at: TimestampSchema.optional(),
		new_price_id: PriceIdSchema.optional(),
		new_quantity: QuantitySchema.min(1).optional(),
		new_payment_method_id: PaymentMethodIdSchema.optional(),
		cancel_at_scheduled_time: z.boolean().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const subscriptionScheduleReleaseSchema =
	SubscriptionScheduleIdRequestSchema;

export const subscriptionScheduleCancelSchema =
	SubscriptionScheduleIdRequestSchema;

export const subscriptionScheduleDeleteSchema =
	SubscriptionScheduleIdRequestSchema;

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

export const subscriptionScheduleResponseSchema = z.object({
	id: SubscriptionScheduleIdSchema,
	object: z.literal("subscription_schedule"),
	subscription_id: SubscriptionIdSchema,
	customer_id: CustomerIdSchema,
	status: ScheduleStatusSchema,
	scheduled_at: TimestampSchema,
	new_price_id: PriceIdSchema.nullable(),
	new_quantity: QuantitySchema.nullable(),
	new_payment_method_id: PaymentMethodIdSchema.nullable(),
	cancel_at_scheduled_time: z.boolean(),
	executed_at: TimestampSchema.nullable(),
	failed_at: TimestampSchema.nullable(),
	error: z.string().nullable(),
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const subscriptionScheduleListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(subscriptionScheduleResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const subscriptionScheduleDeleteResponseSchema = z.object({
	id: SubscriptionScheduleIdSchema,
	object: z.literal("subscription_schedule"),
	deleted: z.literal(true),
});

export type SubscriptionScheduleCreateRequest = z.infer<
	typeof subscriptionScheduleCreateSchema
>;
export type SubscriptionScheduleRetrieveRequest = z.infer<
	typeof subscriptionScheduleRetrieveSchema
>;
export type SubscriptionScheduleUpdateRequest = z.infer<
	typeof subscriptionScheduleUpdateSchema
>;
export type SubscriptionScheduleReleaseRequest = z.infer<
	typeof subscriptionScheduleReleaseSchema
>;
export type SubscriptionScheduleCancelRequest = z.infer<
	typeof subscriptionScheduleCancelSchema
>;
export type SubscriptionScheduleDeleteRequest = z.infer<
	typeof subscriptionScheduleDeleteSchema
>;
export type SubscriptionScheduleListRequest = z.infer<
	typeof subscriptionScheduleListSchema
>;
export type SubscriptionScheduleResponse = z.infer<
	typeof subscriptionScheduleResponseSchema
>;
export type SubscriptionScheduleListResponse = z.infer<
	typeof subscriptionScheduleListResponseSchema
>;
export type SubscriptionScheduleDeleteResponse = z.infer<
	typeof subscriptionScheduleDeleteResponseSchema
>;
