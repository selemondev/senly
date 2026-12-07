import { SeatStatus } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const SubscriptionSeatIdSchema = publicIdSchema("seat");
const SubscriptionItemIdSchema = publicIdSchema("si");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();
const ExternalSeatIdSchema = z.string().min(1).max(255);
const SeatStatusSchema = z.enum(SeatStatus);

export const subscriptionSeatRetrieveSchema = z.object({
	id: SubscriptionItemIdSchema,
	seatId: SubscriptionSeatIdSchema,
});

export const subscriptionSeatAssignSchema = z.object({
	external_seat_id: ExternalSeatIdSchema.describe(
		"Your identifier for the seat holder (user id, email, etc.)",
	),
	customer_id: CustomerIdSchema.optional().describe(
		"The customer who holds the seat. The customer gets their own grant of each active benefit of the item's product, except credits, until the seat is revoked or the subscription stops granting access.",
	),
	metadata: MetadataSchema.optional(),
});

export const subscriptionSeatListSchema = z
	.object({
		status: SeatStatusSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: SubscriptionSeatIdSchema.optional(),
		ending_before: SubscriptionSeatIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const subscriptionSeatResponseSchema = z.object({
	id: SubscriptionSeatIdSchema,
	object: z.literal("subscription_seat"),
	subscription_item_id: SubscriptionItemIdSchema,
	external_seat_id: ExternalSeatIdSchema,
	customer_id: CustomerIdSchema.nullable(),
	status: SeatStatusSchema,
	assigned_at: TimestampSchema,
	revoked_at: TimestampSchema.nullable(),
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const subscriptionSeatListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(subscriptionSeatResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type SubscriptionSeatAssignRequest = z.infer<
	typeof subscriptionSeatAssignSchema
>;
export type SubscriptionSeatListRequest = z.infer<
	typeof subscriptionSeatListSchema
>;
export type SubscriptionSeatResponse = z.infer<
	typeof subscriptionSeatResponseSchema
>;
export type SubscriptionSeatListResponse = z.infer<
	typeof subscriptionSeatListResponseSchema
>;
