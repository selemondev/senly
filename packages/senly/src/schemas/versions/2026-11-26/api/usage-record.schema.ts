import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const UsageRecordIdSchema = publicIdSchema("mbur");
const SubscriptionIdSchema = publicIdSchema("sub");
const SubscriptionItemIdSchema = publicIdSchema("si");
const TimestampSchema = z.number().int();
const LATEST_UNIX_SECONDS = 253_402_300_799;
const RecordedAtSchema = TimestampSchema.min(0).max(LATEST_UNIX_SECONDS);
const QuantitySchema = z.number().int();

export const usageRecordCreateSchema = z.object({
	subscription_item_id: SubscriptionItemIdSchema.describe(
		"The subscription item to report usage for",
	),
	quantity: QuantitySchema.min(0)
		.max(2_147_483_647)
		.describe(
			"The usage quantity to record, from 0 to 2147483647. A quantity of 0 records a reading that fell to zero.",
		),
	recorded_at: RecordedAtSchema.optional().describe(
		"Unix timestamp of when the usage occurred. Defaults to the current time. " +
			"Must be at most 5 minutes after the current time and not before the subscription's open billing period.",
	),
	idempotency_key: z
		.uuid({
			version: "v7",
			error: "idempotency_key must be a version 7 UUID",
		})
		.describe(
			"Required unique key to prevent duplicate usage records. A repeat with the same " +
				"subscription_item_id, quantity, recorded_at and metadata returns the stored record with 201; " +
				"a repeat with any of them changed returns 422 IDEMPOTENCY_KEY_REUSE.",
		),
	metadata: MetadataSchema.optional().describe(
		"Arbitrary key-value pairs for your own tracking",
	),
});

export const usageRecordRetrieveSchema = z.object({
	id: UsageRecordIdSchema,
});

export const usageRecordListSchema = z
	.object({
		subscription_id: SubscriptionIdSchema.optional().describe(
			"Filter by subscription ID",
		),
		subscription_item_id: SubscriptionItemIdSchema.optional().describe(
			"Filter by subscription item ID",
		),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: UsageRecordIdSchema.optional(),
		ending_before: UsageRecordIdSchema.optional(),
		recorded_at_gte: RecordedAtSchema.optional().describe(
			"Only return usage records recorded at or after this Unix timestamp",
		),
		recorded_at_lte: RecordedAtSchema.optional().describe(
			"Only return usage records recorded at or before this Unix timestamp",
		),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const usageRecordResponseSchema = z.object({
	id: UsageRecordIdSchema,
	object: z.literal("usage_record"),
	subscription_id: SubscriptionIdSchema,
	subscription_item_id: SubscriptionItemIdSchema,
	quantity: QuantitySchema,
	recorded_at: TimestampSchema,
	idempotency_key: z.string(),
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
	canceled_at: TimestampSchema.nullable(),
});

export const usageRecordListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(usageRecordResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type UsageRecordCreateRequest = z.infer<typeof usageRecordCreateSchema>;
export type UsageRecordRetrieveRequest = z.infer<
	typeof usageRecordRetrieveSchema
>;
export type UsageRecordListRequest = z.infer<typeof usageRecordListSchema>;
export type UsageRecordResponse = z.infer<typeof usageRecordResponseSchema>;
export type UsageRecordListResponse = z.infer<
	typeof usageRecordListResponseSchema
>;
